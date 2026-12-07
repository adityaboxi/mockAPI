// mock-server/worker-logs/index.js
require('./opentelemetry/universal-logger');  // <-- Add this line FIRST

require('dotenv').config();
const mongoose = require('mongoose');
const Redis = require('ioredis');
const nodemailer = require('nodemailer');

// ---------- MODELS ---------------
const ApiCallLog = require('./models/ApiCallLog');
const BlockedIP = require('./models/BlockedIP');
const Project = require('./models/Project');
const User = require('./models/User');

console.log('[worker-logs] 🚀 Starting worker-logs (High-Concurrency Optimized)...');

// -------- MongoDB Connection (Connection Pooled) ----------
if (!process.env.MONGO_URI) {
  console.error('[worker-logs] ❌ MONGO_URI is not set');
  process.exit(1);
}

mongoose.connect(process.env.MONGO_URI, {
  maxPoolSize: 50,
  minPoolSize: 10,
  serverSelectionTimeoutMS: 5000,
  socketTimeoutMS: 45000,
})
  .then(() => console.log('[worker-logs] ✅ MongoDB connected with high-concurrency pool'))
  .catch(err => {
    console.error('[worker-logs] ❌ MongoDB connection error:', err.message);
    process.exit(1);
  });

// ---------- Redis Connection for Raw Queue Consumers ----------
const REDIS_URL = process.env.INTERNAL_REDIS_URL || 'redis://redis-internal:6379';
const redis = new Redis(REDIS_URL, {
  lazyConnect: true,
  retryStrategy: times => Math.min(times * 100, 3000),
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
});
const emailRedis = redis.duplicate();
redis.on('error', (err) => console.error('[worker-logs] ❌ Redis log client error:', err.message));
emailRedis.on('error', (err) => console.error('[worker-logs] ❌ Redis email client error:', err.message));
let isShuttingDown = false;

async function waitForRedis() {
  console.log('[worker-logs] ⏳ Waiting for Redis to be ready...');
  for (let i = 1; i <= 30; i++) {
    try {
      await redis.ping();
      console.log('[worker-logs] ✅ Redis ready for log consumers');
      return true;
    } catch (err) {
      console.log(`[worker-logs] ⏳ Redis not ready (attempt ${i}/30)`);
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  console.error('[worker-logs] ❌ Redis not ready after 30 attempts');
  process.exit(1);
}

// ---------- Email Transporter (Connection Pooled) ----------
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: Number(process.env.SMTP_PORT) || 587,
  secure: Number(process.env.SMTP_PORT) === 465,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
  pool: true,
  maxConnections: 5,
  maxMessages: 100,
});

transporter.verify()
  .then(() => console.log('[worker-logs] ✅ Email transporter verified'))
  .catch(err => console.warn('[worker-logs] ⚠️ Email transporter warning:', err.message));

// ============================================================
// HIGH-THROUGHPUT MICRO-BATCH CONSUMER: API Logs
// ============================================================
const API_QUEUE_KEY = 'bullmq:bullmq-api-logs:wait';
const API_DEAD_LETTER_KEY = 'bullmq:bullmq-api-logs:dead';

let logBatch = [];
const BATCH_SIZE = 150;
const FLUSH_INTERVAL_MS = 50;
let flushTimer = null;

function normalizeLogDoc(logData) {
  const project_id = logData.project_id;
  if (!project_id) return null;

  const username = project_id.includes('_') ? project_id.split('_')[0] : null;
  const timestamp = logData.timestamp
    ? new Date(typeof logData.timestamp === 'number' ? logData.timestamp * 1000 : logData.timestamp)
    : new Date();

  const latency_ms = Number(logData.latency_ms) || 0;
  const team_latency = Number(logData.team_latency) || 0;
  const user_latency = Number(logData.user_latency) || 0;
  const total_latency = Number(logData.total_latency) || (latency_ms + team_latency + user_latency);

  return {
    project_id,
    path: logData.path || '',
    method: (logData.method || 'GET').toUpperCase(),
    timestamp: isNaN(timestamp.getTime()) ? new Date() : timestamp,
    cache: logData.cache || 'MISS',
    ip: logData.ip || '',
    status: Number(logData.status) || 200,
    latency_ms,
    team_latency,
    user_latency,
    total_latency,
    private: Boolean(logData.private),
    ttl: Number(logData.ttl) || 0,
    username,
  };
}

async function flushLogBatch() {
  if (logBatch.length === 0) return;

  const batchToInsert = logBatch;
  logBatch = [];

  try {
    await ApiCallLog.insertMany(batchToInsert, { ordered: false });
  } catch (err) {
    console.error(`[api-logs] ⚠️ Batch insert warning (${batchToInsert.length} logs):`, err.message);
  }
}

function queueLogForBatch(doc) {
  logBatch.push(doc);
  if (logBatch.length >= BATCH_SIZE) {
    flushLogBatch();
  }
}

async function startApiLogConsumer() {
  console.log('[api-logs] 📡 Starting high-throughput micro-batched log consumer...');
  flushTimer = setInterval(flushLogBatch, FLUSH_INTERVAL_MS);

  while (!isShuttingDown) {
    try {
      const result = await redis.blpop(API_QUEUE_KEY, 1);
      if (result) {
        const [, raw] = result;
        try {
          const logData = JSON.parse(raw);
          const doc = normalizeLogDoc(logData);
          if (doc) {
            queueLogForBatch(doc);
          }
        } catch (parseErr) {
          console.error('[api-logs] ❌ Failed to parse JSON log:', raw);
          await redis.rpush(API_DEAD_LETTER_KEY, raw).catch(() => {});
        }
      }
    } catch (err) {
      if (isShuttingDown) break;
      console.error('[api-logs] ❌ Consumer read error:', err.message);
      await new Promise(r => setTimeout(r, 1000));
    }
  }
}

// ============================================================
// SECURITY & EMAIL WORKER (Handles General Emails + DoS Alerts)
// ============================================================
async function handleDosAlert(data) {
  const { project_id, ip, path, method } = data;
  console.log(`[email] 🚨 DoS alert detected – processing ban for project: ${project_id}, IP: ${ip}`);

  const project = await Project.findOne({ id: project_id }).lean();
  if (!project) {
    console.warn(`[email] ⚠️ Project ${project_id} not found – skipping email notification`);
    return;
  }

  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  try {
    await BlockedIP.findOneAndUpdate(
      { project_id, ip },
      {
        project_id,
        ip,
        reason: 'DoS protection (rate limit exceeded)',
        blockedAt: new Date(),
        expiresAt,
        requestPath: path || '',
        requestMethod: method || 'GET',
        isPrivate: true,
      },
      { upsert: true, new: true }
    );
    console.log(`[email] ✅ IP ${ip} banned until ${expiresAt.toISOString()}`);
  } catch (err) {
    console.error('[email] ❌ Error saving BlockedIP record:', err.message);
  }

  const memberUsernames = [project.username, ...(project.members || [])];
  const uniqueMembers = [...new Set(memberUsernames)];
  const users = await User.find({ username: { $in: uniqueMembers } }).select('email').lean();
  const emails = users.map(u => u.email).filter(e => e && e.trim() !== '');

  if (emails.length > 0) {
    const subject = `🔴 DoS Alert – ${project.projectname} (${project_id})`;
    const body = `Your project "${project.projectname}" (${project_id}) received over rate-limit private requests from IP ${ip}. The IP has been banned for 24 hours.\n\nRequest path: ${path || 'N/A'}\nTime: ${new Date().toISOString()}\n\nThis is an automated security notification.`;

    for (const email of emails) {
      try {
        await transporter.sendMail({
          from: process.env.SMTP_FROM || '"mockAPI Security" <no-reply@mockapi.info>',
          to: email,
          subject,
          text: body,
        });
        console.log(`[email] ✅ DoS alert sent to ${email}`);
      } catch (mailErr) {
        console.error(`[email] ❌ Failed to send to ${email}:`, mailErr.message);
      }
    }
  } else {
    console.warn(`[email] ⚠️ No valid emails found for project members – IP still banned.`);
  }
}

const EMAIL_QUEUE_KEY = 'bullmq:bullmq-email-jobs:wait';
const EMAIL_DEAD_LETTER_KEY = 'bullmq:bullmq-email-jobs:dead';

async function processEmailAlertJob(data) {
  if (!data || typeof data !== 'object' || Object.keys(data).length === 0) return;

  const { project_id, ip, is_private } = data;
  if (project_id && ip && is_private === true) {
    await handleDosAlert(data);
    return;
  }

  if (!data.to) return;
  console.log(`[email] 📧 Sending general email to: ${data.to}`);
  try {
    await transporter.sendMail({
      from: process.env.SMTP_FROM || '"mockAPI" <no-reply@mockapi.info>',
      to: data.to,
      subject: data.subject || 'Notification',
      text: data.body,
      html: data.html,
    });
    console.log(`[email] ✅ General email sent to ${data.to}`);
  } catch (mailErr) {
    console.error(`[email] ❌ Failed to send general email:`, mailErr.message);
  }
}

async function startEmailAlertConsumer() {
  console.log('[email] 📧 Starting DoS & email alert consumer...');
  while (!isShuttingDown) {
    try {
      const result = await emailRedis.blpop(EMAIL_QUEUE_KEY, 1);
      if (result) {
        const [, raw] = result;
        try {
          const data = JSON.parse(raw);
          await processEmailAlertJob(data);
        } catch (parseErr) {
          console.error('[email] ❌ Failed to parse email job JSON:', raw);
          await emailRedis.rpush(EMAIL_DEAD_LETTER_KEY, raw).catch(() => {});
        }
      }
    } catch (err) {
      if (isShuttingDown) break;
      console.error('[email] ❌ Consumer read error:', err.message);
      await new Promise(r => setTimeout(r, 1000));
    }
  }
}

// ============================================================
// BOOTSTRAP & GRACEFUL SHUTDOWN
// ============================================================
waitForRedis().then(() => {
  startApiLogConsumer().catch(err => console.error('[api-logs] ❌ Fatal error:', err));
  startEmailAlertConsumer().catch(err => console.error('[email] ❌ Fatal error:', err));
});

async function shutdown() {
  isShuttingDown = true;
  console.log('[worker-logs] 🔴 Shutting down gracefully...');
  if (flushTimer) clearInterval(flushTimer);
  await flushLogBatch(); // drain buffered logs

  await mongoose.disconnect().catch(() => {});
  await emailRedis.quit().catch(() => {});
  await redis.quit().catch(() => {});
  console.log('[worker-logs] 👋 All workers shut down cleanly');
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

console.log('[worker-logs] 🚀 All workers started and listening!');