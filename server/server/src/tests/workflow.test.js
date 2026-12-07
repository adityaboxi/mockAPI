const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const crypto = require('node:crypto');

// ─── Lightweight Mock Harness ───────────────────────────────────────────────
const state = {
  users: [],
  projects: [],
  histories: [],
  eventLogs: [],
  redisStore: new Map(),
  published: [],
  deletedKeys: [],
  queuedAiJobs: [],
  queuedSyncJobs: [],
  socketEmits: [],
};

function resetState() {
  state.users = [];
  state.projects = [];
  state.histories = [];
  state.eventLogs = [];
  state.redisStore.clear();
  state.published = [];
  state.deletedKeys = [];
  state.queuedAiJobs = [];
  state.queuedSyncJobs = [];
  state.socketEmits = [];
}

const originalLoad = Module._load;
const stubbedModules = {
  uuid: { v4: () => '12345678-1234-1234-1234-123456789012' },
};

Module._load = function (request) {
  if (stubbedModules[request]) return stubbedModules[request];
  return originalLoad.apply(this, arguments);
};

function mockInternal(absOrRelPath, exportsObj, isFromSrc = true) {
  const abs = isFromSrc
    ? path.resolve(__dirname, '..', absOrRelPath)
    : absOrRelPath;
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exportsObj };
}

const fakeRedis = {
  isOpen: true,
  async get(key) {
    return state.redisStore.has(key) ? state.redisStore.get(key) : null;
  },
  async set(key, val, opts = {}) {
    if (opts.NX && state.redisStore.has(key)) return null;
    state.redisStore.set(key, String(val));
    return 'OK';
  },
  async setEx(key, _ttl, val) {
    state.redisStore.set(key, String(val));
    return 'OK';
  },
  async del(keys) {
    const arr = Array.isArray(keys) ? keys : [keys];
    let count = 0;
    for (const k of arr) {
      state.deletedKeys.push(k);
      if (state.redisStore.delete(k)) count++;
    }
    return count;
  },
  async publish(channel, message) {
    state.published.push({ channel, message: JSON.parse(message) });
    return 1;
  },
  async *scanIterator({ MATCH } = {}) {
    const prefix = MATCH ? MATCH.replace(/\*$/, '') : '';
    for (const k of state.redisStore.keys()) {
      if (!prefix || k.startsWith(prefix)) yield k;
    }
  },
};

mockInternal('opentelemetry/universal-logger.js', {});
mockInternal(
  path.resolve(__dirname, '../../../bullmq-worker/opentelemetry/universal-logger.js'),
  {},
  false
);
mockInternal('config/redis.js', {
  redisClient: fakeRedis,
  connectRedis: async () => fakeRedis,
});
mockInternal('queues/aiQueue.js', {
  add: async (name, data) => {
    const job = { id: `ai_job_${state.queuedAiJobs.length + 1}`, name, data };
    state.queuedAiJobs.push(job);
    return job;
  },
  getJob: async () => null,
});
mockInternal('queues/mockSyncQueue.js', {
  addMockSyncJob: async (action, data) => {
    state.queuedSyncJobs.push({ action, data });
    return { id: 'sync_1' };
  },
});
mockInternal('utils/redisMock.js', {
  storeMockDefinition: async () => {},
  deleteMockDefinition: async () => {},
});

mockInternal('models/User.js', {
  findOne: (query) => {
    const found = state.users.find((u) => (!query.username || u.username === query.username)) || null;
    return {
      select: () => ({
        lean: async () => (found ? { ...found } : null),
      }),
      lean: async () => (found ? { ...found } : null),
    };
  },
  findOneAndUpdate: async (filter, update) => {
    const user = state.users.find((u) => {
      if (filter.username && u.username !== filter.username) return false;
      if (filter.$or) {
        const ltCond = filter.$or.find((c) => c.aiCalls?.$lt !== undefined);
        if (ltCond && !((u.aiCalls || 0) < ltCond.aiCalls.$lt)) return false;
      }
      return true;
    });
    if (!user) return null;
    if (update.$inc?.aiCalls) {
      user.aiCalls = (user.aiCalls || 0) + update.$inc.aiCalls;
    }
    return { ...user };
  },
});

mockInternal('models/Project.js', {
  findOne: async (query) => state.projects.find((p) => (!query.id || p.id === query.id)) || null,
  updateOne: async (filter, update) => {
    const proj = state.projects.find((p) => p.id === filter.id);
    if (proj && update.$inc?.noofApis) {
      proj.noofApis = (proj.noofApis || 0) + update.$inc.noofApis;
    }
    return { modifiedCount: proj ? 1 : 0 };
  },
});

class MockProjectApiHistory {
  constructor(doc) {
    Object.assign(this, doc);
  }
  async save() {
    const idx = state.histories.findIndex((h) => h.projectID === this.projectID);
    if (idx >= 0) {
      state.histories[idx] = this;
    } else {
      state.histories.push(this);
    }
    return this;
  }
  static async findOne(query) {
    const found = state.histories.find((h) => {
      if (query.$or) {
        return query.$or.some(
          (c) => (c.projectID && h.projectID === c.projectID) || (c.projectCode && h.projectCode === c.projectCode)
        );
      }
      return true;
    });
    return found || null;
  }
}

mockInternal('models/ProjectApiHistory.js', MockProjectApiHistory);
mockInternal('models/SystemEventLog.js', {
  create: async (doc) => {
    const item = { _id: `log_${state.eventLogs.length + 1}`, ...doc };
    item.toObject = () => ({ ...item });
    state.eventLogs.push(item);
    return item;
  },
});
mockInternal('models/SubscriptionTransaction.js', {});

const { ask_ai } = require('../controllers/ask_ai');
const reverse_ai = require('../controllers/reverse_ai');
const add_api = require('../controllers/add_api');
const update_api = require('../controllers/update_api');
const logsCtrl = require('../controllers/logs');
const deduplication = require('../middleware/deduplication');
const {
  buildFinalResponse,
  generateSampleResponse,
  parseUrlComponents,
} = require('../../../bullmq-worker/utils/aiUtils');

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

describe('AI URL Workflow, Deduplication, Single-Emit Logging & Cache Invalidation', () => {
  beforeEach(() => resetState());

  it('aiUtils extracts URL path, method, pathParams, and queryParams from natural language description', () => {
    const generated = generateSampleResponse({
      geminiInput: 'POST https://api.example.com/api/v1/orders/:orderId/items?includeTax=true&currency=USD',
    });

    assert.equal(generated.protocol, 'https');
    assert.equal(generated.method, 'POST');
    assert.equal(generated.urlPath, 'api/v1/orders/:orderId/items');
    assert.deepEqual(generated.pathParams, [{ key: 'orderId', value: '101' }]);
    assert.deepEqual(generated.queryParams, [
      { key: 'includeTax', value: 'true' },
      { key: 'currency', value: 'USD' },
    ]);

    const normalized = buildFinalResponse({
      urlPath: '/users/{userId}/posts?limit=10',
      method: 'get',
      statusCode: 200,
    }, {});

    assert.equal(normalized.method, 'GET');
    assert.equal(normalized.urlPath, 'users/:userId/posts');
    assert.equal(normalized.pathParams[0].key, 'userId');
    assert.deepEqual(normalized.queryParams, [{ key: 'limit', value: '10' }]);
  });

  it('parseUrlComponents preserves existing param values while filling missing ones', () => {
    const parsed = parseUrlComponents(
      '/teams/:teamId/members/:memberId',
      [{ key: 'teamId', value: 'eng-42' }],
      []
    );
    assert.equal(parsed.urlPath, 'teams/:teamId/members/:memberId');
    assert.deepEqual(parsed.pathParams, [
      { key: 'teamId', value: 'eng-42' },
      { key: 'memberId', value: '101' },
    ]);
  });

  it('ask_ai allows Free users up to 5 calls, blocks 6th with 403, and saves reverse_ai backup even on cache hits', async () => {
    state.users.push({ username: 'alice', role: 'user', subscribe: false, aiCalls: 0 });

    for (let i = 0; i < 5; i++) {
      const res = makeRes();
      await ask_ai(
        { user: { username: 'alice', role: 'user' }, body: { geminiInput: `endpoint ${i}` } },
        res
      );
      assert.equal(res.statusCode, 202);
    }

    // 6th distinct AI call hits free limit
    const res6 = makeRes();
    await ask_ai(
      { user: { username: 'alice', role: 'user' }, body: { geminiInput: 'endpoint 5' } },
      res6
    );
    assert.equal(res6.statusCode, 403);
    assert.equal(res6.body.code, 'AI_LIMIT_REACHED');

    // Cache hit + reverse_ai recovery still works
    const payload = { geminiInput: 'cached endpoint', urlPath: 'items' };
    const hash = crypto
      .createHash('md5')
      .update(JSON.stringify({ geminiInput: 'cached endpoint', urlPath: 'items' }))
      .digest('hex');
    state.redisStore.set(`ai:response:${hash}`, JSON.stringify({ protocol: 'http', urlPath: 'items' }));

    const cachedRes = makeRes();
    await ask_ai({ user: { username: 'alice', role: 'user' }, body: payload }, cachedRes);
    assert.equal(cachedRes.statusCode, 200);
    assert.equal(cachedRes.body.urlPath, 'items');

    const revRes = makeRes();
    await reverse_ai({ body: payload }, revRes);
    assert.equal(revRes.statusCode, 200);
    assert.equal(revRes.body.previousData.urlPath, 'items');
  });

  it('deduplication middleware ignores GET/un-keyed POSTs and blocks duplicate Idempotency-Key with 409', async () => {
    const mw = deduplication(() => fakeRedis);

    let nextCount = 0;
    await mw({ method: 'GET', path: '/api/projects', headers: { 'idempotency-key': 'k1' } }, makeRes(), () => { nextCount++; });
    await mw({ method: 'POST', path: '/api/create-project', headers: {} }, makeRes(), () => { nextCount++; });
    assert.equal(nextCount, 2);

    const res1 = makeRes();
    await mw({ method: 'POST', path: '/api/create-project', headers: { 'idempotency-key': 'dup-1' } }, res1, () => { nextCount++; });
    assert.equal(nextCount, 3);

    const res2 = makeRes();
    await mw({ method: 'POST', path: '/api/create-project', headers: { 'idempotency-key': 'dup-1' } }, res2, () => { nextCount++; });
    assert.equal(res2.statusCode, 409);
    assert.equal(res2.body.code, 'DUPLICATE_REQUEST');
    assert.equal(nextCount, 3);
  });

  it('add_api and update_api publish new_api_log once via Redis and invalidate per-user api_history keys', async () => {
    state.users.push({ username: 'alice', role: 'user', subscribe: true });
    state.projects.push({
      id: 'alice_demo',
      projectname: 'demo',
      username: 'alice',
      invitationCode: 'ABC123',
      members: ['alice', 'bob'],
      isActive: true,
      issubdcribe: true,
      noofApis: 0,
    });

    state.redisStore.set('api_history:alice_demo:alice', 'stale');
    state.redisStore.set('api_history:alice_demo:bob', 'stale');
    state.redisStore.set('api_version:alice_demo:users:v1', 'stale');

    const ioSpy = {
      to(room) {
        return {
          emit(event, data) {
            state.socketEmits.push({ room, event, data });
          },
        };
      },
    };

    const addRes = makeRes();
    await add_api(
      {
        user: { username: 'alice', role: 'user' },
        io: ioSpy,
        body: {
          project_id: 'alice_demo',
          urlpath: 'users',
          apihistorydata: { protocol: 'http', method: 'GET', statusCode: 200 },
        },
      },
      addRes
    );
    assert.equal(addRes.statusCode, 201);

    // Cache keys for both alice and bob must be invalidated
    assert.equal(state.redisStore.has('api_history:alice_demo:alice'), false);
    assert.equal(state.redisStore.has('api_history:alice_demo:bob'), false);
    assert.equal(state.redisStore.has('api_version:alice_demo:users:v1'), false);

    // Redis pub/sub emitted exactly 1 ws:new_api_log and 1 api_history_update, and 0 redundant req.io emits
    const logPubs = state.published.filter((p) => p.channel === 'ws:new_api_log');
    const histPubs = state.published.filter((p) => p.channel === 'api_history_update');
    assert.equal(logPubs.length, 1);
    assert.equal(histPubs.length, 1);
    assert.equal(state.socketEmits.length, 0);

    // Update API emits 1 more log
    const updRes = makeRes();
    await update_api(
      {
        user: { username: 'alice', role: 'user' },
        io: ioSpy,
        body: {
          project_id: 'alice_demo',
          urlpath: 'users',
          apihistorydata: { protocol: 'http', method: 'POST', statusCode: 201 },
        },
      },
      updRes
    );
    assert.equal(updRes.statusCode, 200);
    assert.equal(state.published.filter((p) => p.channel === 'ws:new_api_log').length, 2);

    // logs controller emits once with _id intact
    const logCtrlRes = makeRes();
    await logsCtrl(
      {
        io: ioSpy,
        body: { projectId: 'alice_demo', method: 'GET', url: '/users', action: 'tested', username: 'alice' },
      },
      logCtrlRes
    );
    assert.equal(logCtrlRes.statusCode, 201);
    const latestLog = state.published.filter((p) => p.channel === 'ws:new_api_log').pop().message;
    assert.ok(latestLog._id);
    assert.equal(state.socketEmits.length, 0);
  });
});

describe('Backend Queue, Telemetry & Deploy Pipeline Contracts', () => {
  const fs = require('node:fs');
  const rootDir = path.resolve(__dirname, '../../../..');

  it('queues and workers align on openapi-import, bullmq-latency-store, and DoS email jobs', () => {
    const importQueueSrc = fs.readFileSync(path.join(rootDir, 'server/server/src/queues/importQueue.js'), 'utf8');
    const workerServerSrc = fs.readFileSync(path.join(rootDir, 'mock-server/worker-server/index.js'), 'utf8');
    const workerLogsSrc = fs.readFileSync(path.join(rootDir, 'mock-server/worker-logs/index.js'), 'utf8');
    const openrestySrc = fs.readFileSync(path.join(rootDir, 'mock-server/openresty/nginx.conf'), 'utf8');
    const deadImportWorker = path.join(rootDir, 'server/server/src/workers/importWorker.js');

    assert.equal(fs.existsSync(deadImportWorker), false);
    assert.match(importQueueSrc, /new Queue\('openapi-import'/);
    assert.match(workerServerSrc, /new Worker\(\s*'openapi-import'/);
    assert.match(workerServerSrc, /new Worker\(\s*'bullmq-latency-store'/);

    assert.match(openrestySrc, /lpush\("bullmq:bullmq-email-jobs:wait"/);
    assert.match(workerLogsSrc, /const EMAIL_QUEUE_KEY = 'bullmq:bullmq-email-jobs:wait'/);
    assert.match(workerLogsSrc, /emailRedis\.blpop\(EMAIL_QUEUE_KEY/);
    assert.doesNotMatch(workerLogsSrc, /new Worker\(/);
  });

  it('universal-logger telemetry modules do not hijack SIGTERM/SIGINT with synchronous process.exit', () => {
    const loggerPaths = [
      'server/server/src/opentelemetry/universal-logger.js',
      'server/bullmq-worker/opentelemetry/universal-logger.js',
      'mock-server/worker-logs/opentelemetry/universal-logger.js',
      'mock-server/worker-health/opentelemetry/universal-logger.js',
      'mock-server/worker-server/opentelemetry/universal-logger.js',
      'mock-server/project-container/opentelemetry/universal-logger.js',
    ];

    for (const rel of loggerPaths) {
      const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
      assert.doesNotMatch(content, /process\.on\(['"]SIG(?:TERM|INT)['"],[^)]*process\.exit/);
      assert.match(content, /flushTimer\.unref/);
    }
  });

  it('server health root route and graceful queue shutdown match deploy health checks', () => {
    const serverIndexSrc = fs.readFileSync(path.join(rootDir, 'server/server/src/index.js'), 'utf8');
    const deploySrc = fs.readFileSync(path.join(rootDir, 'deploy.sh'), 'utf8');

    assert.match(serverIndexSrc, /app\.get\(\['\/', '\/health', '\/api\/health'\]/);
    assert.match(serverIndexSrc, /emailWorker\.close/);
    assert.match(serverIndexSrc, /emailQueue\.close/);
    assert.match(serverIndexSrc, /aiQueue\.close/);
    assert.match(deploySrc, /http:\/\/localhost:8081\/health/);
  });
});
