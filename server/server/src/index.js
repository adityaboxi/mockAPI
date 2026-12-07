require('dotenv').config();
require('./opentelemetry/universal-logger');  // <-- Add this line FIRST

const express = require('express');
const requestId = require('./middleware/requestId');
const deduplication = require('./middleware/deduplication');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const http = require('http');
const { Server } = require('socket.io');
const { createClient } = require('redis');
const { createAdapter } = require('@socket.io/redis-adapter');
const xss = require('xss');
const { doubleCsrf } = require('csrf-csrf');
const multer = require('multer');
const { Queue } = require('bullmq');
const { v4: uuidv4 } = require('uuid');
const yaml = require('js-yaml');

const connectDB = require('./config/db');
const { connectRedis } = require('./config/redis');
const { authenticateToken, requireAuth, requireRegisteredUser } = require('./middleware/auth');
const { sweepStaleGuestAccounts } = require('./services/guestCleanupService');
const SystemEventLog = require('./models/SystemEventLog');

// ---------- MODELS ----------
const ApiCallLog = require('./models/ApiCallLog');
const Project = require('./models/Project');
const ProjectLatency = require('./models/ProjectLatency');
const ProjectApiHistory = require('./models/ProjectApiHistory');
const User = require('./models/User');
const TeamLatency = require('./models/TeamLatency');

// ---------- ROUTES ----------
const importRoutes = require('./routes/importRoutes');

const app = express();
const server = http.createServer(app);

console.log('[Server] 🚀 Starting server...');
console.log('[Server] 📌 Environment variables:');
console.log(`  - PORT: ${process.env.PORT || 3000}`);
console.log(`  - CLIENT_URL: ${process.env.CLIENT_URL || 'http://localhost:8082'}`);
console.log(`  - REDIS_URL: ${process.env.REDIS_URL ? '✅ set' : '❌ missing'}`);
console.log(`  - MONGO_URI: ${process.env.MONGO_URI ? '✅ set' : '❌ missing'}`);
console.log(`  - CSRF_SECRET: ${process.env.CSRF_SECRET ? '✅ set' : '❌ missing'}`);

// ================================================================
// TIME WINDOW HELPER (shared by dashboard + latency-stats)
// ================================================================
const TIME_WINDOWS_MS = {
  '1h': 60 * 60 * 1000,
  '6h': 6 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
};
function resolveTimeWindow(range) {
  return TIME_WINDOWS_MS[range] || TIME_WINDOWS_MS['6h'];
}

// ================================================================
// 🚀 SOCKET.IO
// ================================================================
const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_URL || 'http://localhost:8082',
    credentials: true,
  },
  perMessageDeflate: { threshold: 1024 },
  maxHttpBufferSize: 1e6,
  pingInterval: 60000,
  pingTimeout: 20000,
});
console.log('[Socket] ✅ Socket.IO server initialized');

let pubClient, subClient;
let mainRedisClient;
let aiSubscriber, logSubscriber, historySubscriber;
let latencyQueue, projectQueue, mockSyncQueue, openapiImportQueue;
let emailQueue, emailWorker, aiQueue;
let heartbeatInterval, guestSweepInterval;

// -----------------------------------------------------------------
//  HELPER: aggregateAllLatencies
// -----------------------------------------------------------------
async function aggregateAllLatencies(projectIds) {
  console.log(`[DB] aggregateAllLatencies called for ${projectIds.length} projects`);
  if (!projectIds || projectIds.length === 0) {
    console.log('[DB] No project IDs provided, returning empty map');
    return new Map();
  }

  try {
    const stats = await ApiCallLog.aggregate([
      {
        $match: {
          project_id: { $in: projectIds },
          timestamp: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
        }
      },
      {
        $group: {
          _id: {
            project_id: '$project_id',
            path: '$path',
            method: '$method'
          },
          avgLatency: { $avg: { $ifNull: ['$total_latency', '$latency_ms'] } }
        }
      }
    ]);
    console.log(`[DB] aggregateAllLatencies returned ${stats.length} aggregated entries`);

    const map = new Map();
    for (const s of stats) {
      const key = `${s._id.project_id}::${s._id.path}::${s._id.method}`;
      map.set(key, Math.round(s.avgLatency));
    }
    return map;
  } catch (err) {
    console.error('[DB] aggregateAllLatencies error:', err);
    return new Map();
  }
}

// ================================================================
// START SERVER
// ================================================================
const startServer = async () => {
  // --- Check critical environment variables ---
  if (!process.env.CSRF_SECRET) {
    console.error('[FATAL] CSRF_SECRET is not set in environment');
    process.exit(1);
  }
  if (!process.env.CLIENT_URL) {
    console.warn('[WARN] CLIENT_URL not set, defaulting to http://localhost:8082');
  }

  console.log('[Server] 🔌 Connecting to MongoDB...');
  await connectDB();
  console.log('[Server] ✅ MongoDB connected');

  console.log('[Server] 🔌 Connecting to Redis...');
  mainRedisClient = await connectRedis();
  console.log('[Server] ✅ Redis connected');

  // -------------- Redis adapter for Socket.IO ----------
  const redisUrl = process.env.REDIS_URL || 'redis://redis-external:6379';
  try {
    console.log('[Socket] Setting up Redis adapter...');
    pubClient = createClient({ url: redisUrl });
    subClient = pubClient.duplicate();
    await Promise.all([pubClient.connect(), subClient.connect()]);
    io.adapter(createAdapter(pubClient, subClient));
    console.log('[Socket] ✅ Redis adapter connected');
  } catch (err) {
    console.error('[Socket] ❌ Redis adapter failed (non-fatal):', err.message);
  }

  // ---------- Redis Pub/Sub listener for AI events ----------
  console.log('[Redis] Setting up AI Pub/Sub listener...');
  try {
    aiSubscriber = mainRedisClient.duplicate();
    await aiSubscriber.connect();

    const AI_CHANNELS = ['ws:ai:chunk', 'ws:ai:response', 'ws:ai:error'];
    aiSubscriber.subscribe(AI_CHANNELS, (message, channel) => {
      try {
        const data = JSON.parse(message);
        const { userId, jobId, ...payload } = data;
        if (!userId) {
          return;
        }
        const eventName = channel.replace('ws:ai:', '');
        // Emit via io.local so each pod delivers only to its own local sockets (prevents N-pod duplication)
        io.local.to(`user:${userId}`).emit(`ai:${eventName}`, { jobId, ...payload });
      } catch (err) {
        console.error('[AI Pub/Sub] Failed to parse message:', err.message);
      }
    });
    aiSubscriber.on('error', (err) => console.error('[AI Pub/Sub] Redis error:', err.message));
    console.log('[Redis] ✅ AI Pub/Sub listener started');
  } catch (err) {
    console.error('[Redis] AI Pub/Sub listener failed to connect:', err.message);
  }

  // ---------- Redis Pub/Sub listener for new API logs ----------
  console.log('[Redis] Setting up log Pub/Sub listener...');
  try {
    logSubscriber = mainRedisClient.duplicate();
    await logSubscriber.connect();

    logSubscriber.subscribe('ws:new_api_log', async (message) => {
      try {
        const logData = JSON.parse(message);
        const targetProjectId = logData.projectId || logData.project_id;
        if (targetProjectId) {
          io.local.to(targetProjectId).emit('new_api_log', logData);
        } else {
          io.local.emit('new_api_log', logData);
        }

        // Non-blocking scan & invalidate cached latency-stats for this project
        if (targetProjectId && mainRedisClient && mainRedisClient.isOpen) {
          try {
            const keysToDel = [];
            for await (const k of mainRedisClient.scanIterator({ MATCH: `latStats:${targetProjectId}:*`, COUNT: 100 })) {
              keysToDel.push(k);
            }
            if (keysToDel.length > 0) {
              await mainRedisClient.del(keysToDel).catch(() => {});
            }
          } catch (_) {}
        }
      } catch (err) {
        console.error('[Log Pub/Sub] Failed to parse log message:', err.message);
      }
    });
    logSubscriber.on('error', (err) => console.error('[Log Pub/Sub] Redis error:', err.message));
    console.log('[Redis] ✅ Log Pub/Sub listener started');
  } catch (err) {
    console.error('[Redis] Log Pub/Sub listener failed to connect:', err.message);
  }

  // ---------- Redis Pub/Sub listener for API history updates ----------
  console.log('[Redis] Setting up API history Pub/Sub listener...');
  try {
    historySubscriber = mainRedisClient.duplicate();
    await historySubscriber.connect();

    historySubscriber.subscribe('api_history_update', (message) => {
      try {
        const { projectId } = JSON.parse(message);
        if (projectId) {
          io.local.to(projectId).emit('api_history_update', { projectId });
        }
      } catch (err) {
        console.error('[History Pub/Sub] Failed to parse message:', err.message);
      }
    });
    historySubscriber.subscribe('user_notification', (message) => {
      try {
        const { room, event, data } = JSON.parse(message);
        if (room && event) {
          io.local.to(room).emit(event, data);
        }
      } catch (err) {
        console.error('[Notification Pub/Sub] Failed to parse message:', err.message);
      }
    });
    historySubscriber.on('error', (err) => console.error('[History Pub/Sub] Redis error:', err.message));
    console.log('[Redis] ✅ API history Pub/Sub listener started');
  } catch (err) {
    console.error('[Redis] History Pub/Sub listener failed to connect:', err.message);
  }

  // ---------- BullMQ queues ----------
  console.log('[Queue] Initializing BullMQ queues...');
  const queueConnection = {
    connection: {
      url: redisUrl,
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    },
  };

  latencyQueue = new Queue('bullmq-latency-store', queueConnection);
  projectQueue = require('./queues/projectQueue');
  mockSyncQueue = require('./queues/mockSyncQueue');
  openapiImportQueue = require('./queues/importQueue');
  aiQueue = require('./queues/aiQueue');

  console.log('[Queue] ✅ Queues initialized');

  // Load email worker
  ({ emailQueue, emailWorker } = require('./queues/emailQueue'));
  console.log('[Queue] ✅ Email worker loaded');

  // ---------- CORS ---------------
  const envOrigins = process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()) : [];
  const allowedOrigins = [
    process.env.CLIENT_URL,
    ...envOrigins,
    'http://localhost:8082',
    'http://localhost:5173',
    'http://localhost:8081',
    'http://localhost:3000',
  ].filter(Boolean);

  app.use(cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin) || process.env.NODE_ENV !== 'production') {
        callback(null, true);
      } else {
        callback(null, true);
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Cookie',
      'X-Requested-With',
      'Accept',
      'x-guest-token',
      'x-auth-token',
      'X-Request-Id',
      'Idempotency-Key',
      'X-Idempotency-Key',
    ],
  }));

  app.use(requestId);
  app.use(express.json());
  app.use(express.text({ type: ['text/*', 'application/json'] }));
  app.use(cookieParser());
  app.use(deduplication(() => mainRedisClient));
  app.use((req, res, next) => { req.io = io; next(); });

  // ---------- XSS sanitization ----------
  app.use((req, res, next) => {
    const sanitize = (obj) => {
      for (const key in obj) {
        if (typeof obj[key] === 'string') {
          obj[key] = xss(obj[key]);
        } else if (obj[key] && typeof obj[key] === 'object') {
          sanitize(obj[key]);
        }
      }
    };
    if (req.body) sanitize(req.body);
    if (req.query) sanitize(req.query);
    if (req.params) sanitize(req.params);
    next();
  });

  // ---------- CSRF Protection ----------
  const { generateToken, doubleCsrfProtection } = doubleCsrf({
    getSecret: () => process.env.CSRF_SECRET,
    cookieName: 'x-csrf-token',
    cookieOptions: {
      httpOnly: true,
      sameSite: 'strict',
      secure: process.env.NODE_ENV === 'production',
    },
    size: 64,
    ignoredMethods: ['GET', 'HEAD', 'OPTIONS'],
  });
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/health') return next();
    doubleCsrfProtection(req, res, next);
  });
  app.get('/api/csrf-token', (req, res) => {
    res.json({ csrfToken: generateToken(req, res) });
  });
  app.get(['/', '/health', '/api/health'], (req, res) => {
    res.status(200).json({ status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() });
  });

  // ================================================================
  // CONTROLLERS (imports)
  // ================================================================
  const login = require('./controllers/login');
  const setuser = require('./controllers/setuser');
  const isemailvalid = require('./controllers/isemailvalid');
  const isvalidusername = require('./controllers/isvalidusername');
  const otp_resend = require('./controllers/otp_resend');
  const otp_verify = require('./controllers/otp_verify');
  const logout = require('./controllers/logout');
  const sync_auth = require('./controllers/sync_auth');
  const guest_session = require('./controllers/guest_session');
  const create_project = require('./controllers/create_project');
  const projects = require('./controllers/projects');
  const join_project = require('./controllers/join_project');
  const updateProjectStatus = require('./controllers/updateProjectStatus');
  const api_history = require('./controllers/api_history');
  const update_api = require('./controllers/update_api');
  const add_api = require('./controllers/add_api');
  const verify_project = require('./controllers/verify_project');
  const api_version_data = require('./controllers/api_version_data');
  const reset_invitation_code = require('./controllers/reset_invitation_code');
  const verify_invitationcode_otp = require('./controllers/verify_invitationcode_otp');
  const approve_project_request = require('./controllers/approve_project_request');
  const get_received_requests = require('./controllers/get_received_requests');
  const get_sent_requests = require('./controllers/get_sent_requests');
  const revoke_request = require('./controllers/revoke_request');
  const get_user_apis = require('./controllers/get_user_apis');
  const delete_api_version = require('./controllers/delete_api_version');
  const reverse_ai = require('./controllers/reverse_ai');
  const subscribe = require('./controllers/subscribe');
  const logs = require('./controllers/logs');
  const unsubscribe = require('./controllers/unsubscribe');
  const { ask_ai, getAiResult } = require('./controllers/ask_ai');
  const delete_project = require('./controllers/delete_project');
  const subscribeRouter = require('./controllers/subscribeproject');
  const unsubscribeProject = require('./controllers/unsubscribeproject');
  const forgotPassword = require('./controllers/forgot_password');
  const verifyForgotOtp = require('./controllers/verify_forgot_otp');
  const resetPassword = require('./controllers/reset_password');
  const changePassword = require('./controllers/changePassword');
  const cleanup_guest_session = require('./controllers/cleanup_guest_session');
  const subscriptionCtrl = require('./controllers/subscription');
  const SubscriptionTransaction = require('./models/SubscriptionTransaction');

  // ================================================================
  // ROUTES
  // ================================================================
  console.log('[Server] 📡 Registering routes...');

  // Auth routes
  app.post('/api/isemailvalid', isemailvalid);
  app.post('/api/isvalidusername', isvalidusername);
  app.post('/api/setuser', setuser);
  app.post('/api/login', login);
  app.post('/api/logout', logout);
  app.post('/api/otp-resend', otp_resend);
  app.post('/api/otp-verify', otp_verify);
  app.get('/api/sync-auth', sync_auth);
  app.post('/api/guest-session', guest_session);
  app.post('/api/guest-session/cleanup', cleanup_guest_session);
  app.delete('/api/guest-session', cleanup_guest_session);

  // ── NEW: Unified subscription routes ──────────────────────────────
  app.get('/api/subscription/plans', subscriptionCtrl.plans);
  app.get('/api/subscription/status', authenticateToken, subscriptionCtrl.requireSubscriptionUser, subscriptionCtrl.status);
  app.get('/api/subscription/history', authenticateToken, subscriptionCtrl.requireSubscriptionUser, subscriptionCtrl.history);
  app.post('/api/subscription/checkout', authenticateToken, subscriptionCtrl.requireSubscriptionUser, subscriptionCtrl.checkout);
  app.post('/api/subscription/cancel', authenticateToken, subscriptionCtrl.requireSubscriptionUser, subscriptionCtrl.cancel);

  // Legacy compat routes — now backed by subscriptionService
  app.post('/api/subscribe', authenticateToken, requireRegisteredUser, subscribe);
  app.post('/api/unsubscribe', authenticateToken, requireRegisteredUser, unsubscribe);

  app.post('/api/create-project', authenticateToken, requireAuth, create_project);
  app.post('/api/join-project', authenticateToken, requireRegisteredUser, join_project);
  app.get('/api/projects', authenticateToken, projects);
  app.patch('/api/projects/:projectId/status', authenticateToken, requireAuth, updateProjectStatus);
  app.post('/api/verify-project', authenticateToken, verify_project);
  app.post('/api/reset-invitation-code', authenticateToken, requireRegisteredUser, reset_invitation_code);
  app.post('/api/verify-invitationcode-otp', authenticateToken, requireRegisteredUser, verify_invitationcode_otp);
  app.delete('/api/deleteproject', authenticateToken, requireAuth, delete_project);

  app.get('/api/requests/received', authenticateToken, get_received_requests);
  app.get('/api/requests/sent', authenticateToken, get_sent_requests);
  app.post('/api/requests/accept/:requestId', authenticateToken, requireRegisteredUser, approve_project_request);
  app.delete('/api/requests/revoke/:requestId', authenticateToken, requireRegisteredUser, revoke_request);

  app.get('/api/user-apis', authenticateToken, get_user_apis);
  app.post('/api/update-api', authenticateToken, requireAuth, update_api);
  app.post('/api/add-api', authenticateToken, requireAuth, add_api);
  app.post('/api/api-version-data', authenticateToken, api_version_data);
  app.get('/api/api-history', authenticateToken, api_history);
  app.delete('/api/versions/delete/:versionId', authenticateToken, requireAuth, delete_api_version);

  app.post('/api/ask-ai', authenticateToken, requireAuth, ask_ai);
  app.get('/api/ai-result/:jobId', authenticateToken, getAiResult);
  app.post('/api/reverse-ai', authenticateToken, requireAuth, reverse_ai);

  app.post('/api/logs', authenticateToken, logs);

  app.post('/api/forgot-password', forgotPassword);
  app.post('/api/verify-forgot-otp', verifyForgotOtp);
  app.post('/api/reset-password', resetPassword);
  app.post('/api/unsubscribeproject', authenticateToken, requireRegisteredUser, unsubscribeProject);
  app.post('/api/subscribeproject', authenticateToken, requireRegisteredUser, subscribeRouter);
  app.post('/api/change-password', authenticateToken, requireRegisteredUser, changePassword);

  app.get('/', (req, res) => {
    res.json({ status: 'ok', message: 'Server is running' });
  });

  // ---- LATENCY TEST -----
  app.get('/api/latency-test', (req, res) => {
    res.json({ timestamp: Date.now() });
  });

  // ---- LATENCY REPORT ----
  app.post('/api/latency-report', authenticateToken, async (req, res) => {
    try {
      const { project_id, rtts } = req.body || {};

      let avgRtt;
      if (Array.isArray(rtts) && rtts.length > 0) {
        const sum = rtts.reduce((a, b) => a + Number(b || 0), 0);
        avgRtt = Math.round(sum / rtts.length);
      } else if (typeof rtts === 'number' && Number.isFinite(rtts)) {
        avgRtt = Math.max(0, Math.round(rtts));
      } else {
        return res.status(400).json({ error: 'Invalid rtts, expected array or number' });
      }

      const username = req.user.username;

      // 1. Always update User's baseline latency field & Redis baseline
      await User.findOneAndUpdate(
        { username },
        { latency: avgRtt },
        { new: true }
      );
      if (mainRedisClient && mainRedisClient.isOpen) {
        await mainRedisClient.setEx(`user:baseline_latency:${username}`, 3600, String(avgRtt)).catch(() => {});
        await mainRedisClient.del(`dashboard:${username}`).catch(() => {});
      }

      // Resolve target projects: explicit project_id, or all user projects for baseline sync on login/guest
      let targetProjectIds = [];
      if (project_id) {
        targetProjectIds = [project_id];
      } else {
        const userProjects = await Project.find({
          $or: [{ username }, { members: username }],
        }).select('id').lean();
        targetProjectIds = userProjects.map((p) => p.id);
      }

      let lastTeamLatency = avgRtt;
      let lastProjectAvg = avgRtt;

      for (const pid of targetProjectIds) {
        let teamLat = await TeamLatency.findOne({ project_id: pid, username });
        if (teamLat) {
          const total = teamLat.averageRtt * teamLat.sampleCount + avgRtt;
          teamLat.sampleCount += 1;
          teamLat.averageRtt = Math.round(total / teamLat.sampleCount);
          await teamLat.save();
        } else {
          teamLat = await TeamLatency.create({
            project_id: pid,
            username,
            averageRtt: avgRtt,
            sampleCount: 1,
          });
        }
        lastTeamLatency = teamLat.averageRtt;

        const allTeamLatencies = await TeamLatency.find({ project_id: pid }).select('averageRtt').lean();
        let projectAvg = avgRtt;
        if (allTeamLatencies.length > 0) {
          const total = allTeamLatencies.reduce((sum, doc) => sum + doc.averageRtt, 0);
          projectAvg = Math.round(total / allTeamLatencies.length);

          await ProjectLatency.findOneAndUpdate(
            { project_id: pid },
            {
              averageRtt: projectAvg,
              sampleCount: allTeamLatencies.length,
            },
            { upsert: true, new: true }
          );
        }
        lastProjectAvg = projectAvg;

        if (mainRedisClient && mainRedisClient.isOpen) {
          await mainRedisClient.setEx(`user:latency:${pid}:${username}`, 3600, String(avgRtt)).catch(() => {});
        }

        if (latencyQueue && projectAvg >= 0) {
          latencyQueue.add('update-project-avg', {
            project_id: pid,
            averageRtt: projectAvg,
          }).catch(() => {});
          latencyQueue.add('store-member-latency', {
            project_id: pid,
            username,
            rtt: avgRtt,
          }).catch(() => {});
        }
      }

      return res.json({
        success: true,
        userLatency: avgRtt,
        teamLatency: lastTeamLatency,
        projectAverage: lastProjectAvg,
        syncedProjects: targetProjectIds.length,
      });
    } catch (err) {
      console.error('[API] Error in latency-report:', err);
      return res.status(500).json({ error: 'Failed to save latency report' });
    }
  });

  // ---- IMPORT ROUTES ----
  // This handles /api/import-openapi and /api/import-status/:jobId
  app.use('/api', importRoutes);

  // ---- DASHBOARD DATA ----
  app.get('/api/dashboard-data', authenticateToken, async (req, res) => {
    const username = req.user.username;
    console.log(`[API] GET /api/dashboard-data (user: ${username})`);
    try {
      const cacheKey = `dashboard:${username}`;
      if (mainRedisClient && mainRedisClient.isOpen) {
        try {
          const cached = await mainRedisClient.get(cacheKey);
          if (cached) {
            console.log(`[Redis] Cache hit for ${cacheKey}`);
            return res.json(JSON.parse(cached));
          }
          console.log(`[Redis] Cache miss for ${cacheKey}`);
        } catch (_) {}
      }

      console.log(`[DB] Fetching projects for user ${username}`);
      const projects = await Project.find({
        $or: [{ username }, { members: username }]
      }).lean();
      console.log(`[DB] Found ${projects.length} projects`);

      if (projects.length === 0) {
        return res.json({ projects: [] });
      }

      const projectIds = projects.map(p => p.id);
      console.log(`[DB] Project IDs: ${projectIds.join(', ')}`);

      const latencyDocs = await ProjectLatency.find({
        project_id: { $in: projectIds }
      }).lean();
      const latencyMap = new Map(latencyDocs.map(d => [d.project_id, d]));

      const histories = await ProjectApiHistory.find({
        projectID: { $in: projectIds }
      }).lean();
      const historyMap = new Map(histories.map(h => [h.projectID, h]));

      const rttKeys = projectIds.map(id => `user:latency:${id}:${username}`);
      const networkRttMap = new Map();
      let baselineRtt = null;
      if (mainRedisClient && mainRedisClient.isOpen) {
        try {
          const [rttValues, baselineVal] = await Promise.all([
            rttKeys.length > 0 ? mainRedisClient.mGet(rttKeys) : Promise.resolve([]),
            mainRedisClient.get(`user:baseline_latency:${username}`),
          ]);
          if (baselineVal !== null && baselineVal !== undefined) {
            const parsedBase = parseInt(baselineVal, 10);
            if (Number.isFinite(parsedBase)) baselineRtt = parsedBase;
          }
          projectIds.forEach((id, idx) => {
            const val = Array.isArray(rttValues) ? rttValues[idx] : null;
            if (val !== null && val !== undefined) {
              const parsed = parseInt(val, 10);
              if (Number.isFinite(parsed)) networkRttMap.set(id, parsed);
            }
          });
        } catch (_) {}
      }
      if (baselineRtt === null) {
        const userDoc = await User.findOne({ username }).select('latency').lean();
        if (userDoc && typeof userDoc.latency === 'number' && userDoc.latency > 0) {
          baselineRtt = userDoc.latency;
        }
      }

      let latStatsMap = new Map();
      try {
        latStatsMap = await aggregateAllLatencies(projectIds);
      } catch (aggErr) {
        console.warn('[dashboard-data] aggregateAllLatencies warning:', aggErr.message);
      }

      const enriched = projects.map(project => {
        const rttDoc = latencyMap.get(project.id);
        const projectRtt = rttDoc ? rttDoc.averageRtt : baselineRtt;
        const userRtt = networkRttMap.get(project.id) ?? baselineRtt ?? null;

        const history = historyMap.get(project.id);
        const endpoints = history ? history.endpoints : [];

        const apisWithLatency = endpoints.map(endpoint => {
          const versionsWithLatency = (endpoint.versions || []).map(ver => {
            const key = `${project.id}::${ver.urlPath}::${ver.method}`;
            const serverLatency = latStatsMap.get(key) || 0;
            const totalLatency = userRtt !== null ? serverLatency + userRtt : serverLatency;
            return {
              version: ver.version,
              label: ver.version,
              latency: totalLatency,
              urlPath: ver.urlPath
            };
          });

          const primaryVer = (endpoint.versions && endpoint.versions[0]) || {};
          return {
            id: endpoint._id,
            path: endpoint.baseUrlPath,
            method: primaryVer.method || 'GET',
            versions: versionsWithLatency
          };
        });

        return {
          id: project.id,
          name: project.projectname,
          averageRtt: projectRtt,
          apis: apisWithLatency
        };
      });

      const response = { projects: enriched };
      if (mainRedisClient && mainRedisClient.isOpen) {
        try {
          await mainRedisClient.setEx(cacheKey, 15, JSON.stringify(response));
          console.log(`[Redis] Cached dashboard data for ${cacheKey}`);
        } catch (_) {}
      }
      res.json(response);
    } catch (err) {
      console.error('[API] Error in dashboard-data:', err);
      res.status(500).json({ error: err.message || 'Failed to load dashboard data' });
    }
  });

  // ---- LATENCY STATS ----
  app.get('/api/latency-stats', authenticateToken, async (req, res) => {
    const { project_id, path, method } = req.query;
    const range = req.query.range || '6h';
    console.log(`[API] GET /api/latency-stats (user: ${req.user.username}) – project: ${project_id}, path: ${path}, method: ${method}, range: ${range}`);

    try {
      if (!project_id || !path || !method) {
        console.warn('[API] Missing query params');
        return res.status(400).json({ error: 'Missing project_id, path, or method' });
      }

      const since = new Date(Date.now() - resolveTimeWindow(range));
      console.log(`[API] Fetching stats since ${since.toISOString()}`);

      const cacheKey = `latStats:${project_id}:${path}:${method}:${range}`;
      if (mainRedisClient && mainRedisClient.isOpen) {
        try {
          const cached = await mainRedisClient.get(cacheKey);
          if (cached) {
            console.log(`[Redis] Cache hit for ${cacheKey}`);
            return res.json(JSON.parse(cached));
          }
          console.log(`[Redis] Cache miss for ${cacheKey}`);
        } catch (_) {}
      }

      const pipeline = [
        {
          $match: {
            project_id,
            path,
            method: method.toUpperCase(),
            timestamp: { $gte: since }
          }
        },
        {
          $group: {
            _id: {
              $toDate: {
                $subtract: [
                  { $toLong: '$timestamp' },
                  { $mod: [{ $toLong: '$timestamp' }, 1000 * 60 * 5] }
                ]
              }
            },
            avgLatency: { $avg: { $ifNull: ['$total_latency', '$latency_ms'] } },
            requests: { $sum: 1 }
          }
        },
        { $sort: { _id: 1 } },
        {
          $project: {
            _id: 0,
            time: { $dateToString: { format: '%Y-%m-%dT%H:%M:%S.000Z', date: '$_id' } },
            latency: { $round: ['$avgLatency', 0] },
            requests: 1
          }
        }
      ];

      console.log(`[DB] Executing latency stats aggregation for project ${project_id}`);
      const points = await ApiCallLog.aggregate(pipeline);
      console.log(`[DB] Got ${points.length} data points`);
      const response = { points };

      if (mainRedisClient && mainRedisClient.isOpen) {
        try {
          await mainRedisClient.setEx(cacheKey, 30, JSON.stringify(response));
          console.log(`[Redis] Cached latency stats for ${cacheKey}`);
        } catch (_) {}
      }
      res.json(response);
    } catch (err) {
      console.error('[API] Error in latency-stats:', err);
      res.status(500).json({ error: err.message || 'Failed to fetch latency stats' });
    }
  });

  // ---- RECENT API CALL LOGS (Real-Time Live Telemetry) ----
  app.get('/api/recent-logs', authenticateToken, async (req, res) => {
    const { project_id } = req.query;
    try {
      if (!project_id) {
        return res.status(400).json({ error: 'Missing project_id' });
      }
      const logs = await ApiCallLog.find({ project_id })
        .sort({ timestamp: -1 })
        .limit(30)
        .lean();
      return res.json({ logs: logs || [] });
    } catch (err) {
      console.error('[API] Error in recent-logs:', err);
      return res.status(500).json({ error: err.message || 'Failed to fetch recent logs' });
    }
  });

  // ================================================================
  // SOCKET.IO EVENTS
  // ================================================================
  io.engine.on('connection_error', (err) => {
    console.error('[Socket] Handshake error:', err.message, err.context);
  });

  io.on('connection', (socket) => {
    socket.on('join_room', (roomName) => {
      if (roomName && typeof roomName === 'string') {
        socket.join(roomName);
      }
    });

    socket.on('leave_room', (roomName) => {
      if (roomName && typeof roomName === 'string') {
        socket.leave(roomName);
      }
    });

    socket.on('join_project', async (projectId) => {
      if (!projectId || typeof projectId !== 'string') return;
      socket.join(projectId);
      try {
        const cacheKey = `initial_logs:${projectId}`;
        let logs = null;
        const cacheClient = mainRedisClient && mainRedisClient.isOpen ? mainRedisClient : pubClient;
        if (cacheClient && cacheClient.isOpen) {
          const cached = await cacheClient.get(cacheKey).catch(() => null);
          if (cached) logs = JSON.parse(cached);
        }
        if (!logs) {
          logs = await SystemEventLog.find({ projectId })
            .sort({ createdAt: -1 })
            .limit(50)
            .lean();
          if (cacheClient && cacheClient.isOpen) {
            await cacheClient.setEx(cacheKey, 15, JSON.stringify(logs)).catch(() => {});
          }
        }
        socket.emit('initial_logs', logs);
      } catch (err) {
        console.error('[Socket] Error fetching logs:', err.message);
        socket.emit('initial_logs', []);
      }
    });

    socket.on('leave_project', (projectId) => {
      if (projectId && typeof projectId === 'string') {
        socket.leave(projectId);
      }
    });

    socket.on('disconnect', () => {});
  });

  const HEARTBEAT_INTERVAL = parseInt(process.env.HEARTBEAT_INTERVAL, 10) || 60000;
  heartbeatInterval = setInterval(() => {
    io.local.emit('heartbeat', { timestamp: Date.now() });
  }, HEARTBEAT_INTERVAL);
  console.log(`[Socket] Heartbeat interval set to ${HEARTBEAT_INTERVAL}ms`);

  // Background sweep for abandoned guest accounts
  const GUEST_SWEEP_INTERVAL = 15 * 60 * 1000; // 15 minutes
  guestSweepInterval = setInterval(sweepStaleGuestAccounts, GUEST_SWEEP_INTERVAL);
  sweepStaleGuestAccounts().catch(e => console.warn('[guestCleanup] Initial sweep error:', e.message));
  console.log('[Server] ✅ Background guest cleanup scheduled');

  // ================================================================
  // GRACEFUL SHUTDOWN
  // ================================================================
  const gracefulShutdown = async () => {
    console.log('[Server] 🔴 Shutting down gracefully...');
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    if (guestSweepInterval) clearInterval(guestSweepInterval);

    console.log('[Queue] Closing queues...');
    if (emailWorker) await emailWorker.close().catch(() => {});
    if (emailQueue) await emailQueue.close().catch(() => {});
    if (aiQueue) await aiQueue.close().catch(() => {});
    if (latencyQueue) await latencyQueue.close().catch(() => {});
    if (projectQueue) await projectQueue.close().catch(() => {});
    if (mockSyncQueue) await mockSyncQueue.close().catch(() => {});
    if (openapiImportQueue) await openapiImportQueue.close().catch(() => {});

    console.log('[Redis] Quitting Redis clients...');
    if (pubClient) await pubClient.quit().catch(() => {});
    if (subClient) await subClient.quit().catch(() => {});
    if (mainRedisClient) await mainRedisClient.quit().catch(() => {});
    if (aiSubscriber) await aiSubscriber.quit().catch(() => {});
    if (logSubscriber) await logSubscriber.quit().catch(() => {});
    if (historySubscriber) await historySubscriber.quit().catch(() => {});

    console.log('[Server] Closing HTTP server...');
    server.close(() => {
      console.log('[Server] ✅ Shutdown complete');
      process.exit(0);
    });
    setTimeout(() => {
      console.error('[Server] ⏰ Shutdown timeout, forcing exit');
      process.exit(1);
    }, 5000);
  };
  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);

  const PORT = process.env.PORT || 3000;
  server.listen(PORT, () => {
    console.log(`[Server] ✅ Listening on port ${PORT}`);
  });
};

startServer().catch((err) => {
  console.error('[Server] ❌ Fatal startup error:', err);
  process.exit(1);
});