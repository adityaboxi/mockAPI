require('../opentelemetry/universal-logger');  // <-- Add this line FIRST

const { connectRedis } = require('../config/redis');
const crypto = require('crypto');
const aiQueue = require('../queues/aiQueue');
const User = require('../models/User');
const { getPlanLimits } = require('../services/subscriptionService');

function sortObjectKeys(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sortObjectKeys);
  return Object.keys(obj)
    .sort()
    .reduce((sorted, key) => {
      sorted[key] = sortObjectKeys(obj[key]);
      return sorted;
    }, {});
}

function getCacheKey(payload) {
  const sortedPayload = sortObjectKeys(payload);
  const jsonStr = JSON.stringify(sortedPayload);
  const hash = crypto.createHash('md5').update(jsonStr).digest('hex');
  return `ai:response:${hash}`;
}

function getOriginalKey(payload) {
  const sortedPayload = sortObjectKeys(payload);
  const jsonStr = JSON.stringify(sortedPayload);
  const hash = crypto.createHash('md5').update(jsonStr).digest('hex');
  return `ai:original:${hash}`;
}

async function ask_ai(req, res) {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const isGuest = req.user.isGuest === true || req.user.role === 'guest';
    if (isGuest) {
      return res.status(403).json({ error: 'Guests cannot use AI features. Please sign up.' });
    }

    const username = req.user.username;
    if (!username) {
      return res.status(401).json({ error: 'Invalid user token' });
    }

    const userDoc = await User.findOne({ username }).select('role subscribe aiCalls').lean();
    if (!userDoc) {
      return res.status(404).json({ error: 'User not found' });
    }

    const isSubscribed = userDoc.subscribe === true;
    const limits = getPlanLimits(userDoc);
    const maxAiCalls = limits.aiCalls ?? 5;

    const userInput = req.body;
    if (!userInput || typeof userInput !== 'object') {
      return res.status(400).json({ error: 'Invalid input' });
    }

    const cacheKey = getCacheKey(userInput);
    const originalKey = getOriginalKey(userInput);
    const ttl = parseInt(process.env.TTL_REVERSE_AI_RESPONSE, 10) || 120;

    let client = null;
    try {
      client = await connectRedis();
    } catch (_) {
      client = null;
    }

    // Store original payload for reverse-ai even before cache return
    if (client && client.isOpen) {
      await client.setEx(originalKey, ttl, JSON.stringify(userInput)).catch(() => {});
      const cached = await client.get(cacheKey).catch(() => null);
      if (cached) {
        return res.status(200).json(JSON.parse(cached));
      }
    }

    // Enforce Free tier AI quota atomically (Pro has Infinity)
    if (!isSubscribed && Number.isFinite(maxAiCalls)) {
      const updated = await User.findOneAndUpdate(
        {
          username,
          $or: [
            { aiCalls: { $lt: maxAiCalls } },
            { aiCalls: { $exists: false } },
          ],
        },
        { $inc: { aiCalls: 1 } },
        { new: true, select: 'aiCalls' }
      );
      if (!updated) {
        return res.status(403).json({
          error: `Free plan limit of ${maxAiCalls} AI calls reached. Upgrade to Pro for unlimited AI generation.`,
          code: 'AI_LIMIT_REACHED',
        });
      }
    }

    const job = await aiQueue.add('generate-ai', {
      userInput,
      userId: username,
      isGuest,
      isSubscribed,
      cacheKey,
    });

    return res.status(202).json({
      jobId: job.id,
      status: 'queued',
    });
  } catch (error) {
    console.error('[ask-ai] Error:', error.message);
    return res.status(500).json({ error: 'Failed to enqueue AI request' });
  }
}

async function getAiResult(req, res) {
  try {
    const { jobId } = req.params;
    const job = await aiQueue.getJob(jobId);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    const state = await job.getState();
    const result = job.returnvalue;

    if (state === 'completed') {
      return res.json({ status: 'completed', result });
    } else if (state === 'failed') {
      return res.json({ status: 'failed', error: job.failedReason });
    } else {
      return res.json({ status: 'pending' });
    }
  } catch (error) {
    console.error('[getAiResult] Error:', error.message);
    return res.status(500).json({ error: 'Failed to fetch job status' });
  }
}

module.exports = { ask_ai, getAiResult };
