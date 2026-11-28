const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

// ─── Lightweight Mock Harness (works with or without host node_modules) ─────
const state = {
  users: [],
  projects: [],
  transactions: [],
  deletedKeys: [],
};

const resetState = () => {
  state.users = [];
  state.projects = [];
  state.transactions = [];
  state.deletedKeys = [];
};

// Intercept external modules that may not be installed on host
const originalLoad = Module._load;
const stubbedModules = {
  'uuid': { v4: () => '11111111-2222-3333-4444-555555555555' },
};

Module._load = function (request, parent, isMain) {
  if (stubbedModules[request]) return stubbedModules[request];
  return originalLoad.apply(this, arguments);
};

// Helper to pre-populate require.cache for internal dependencies
function mockInternal(relPathFromSrc, exportsObj) {
  const abs = path.resolve(__dirname, '..', relPathFromSrc);
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exportsObj };
}

mockInternal('opentelemetry/universal-logger.js', {});

mockInternal('config/redis.js', {
  connectRedis: async () => ({
    isOpen: true,
    del: async (key) => {
      state.deletedKeys.push(key);
      return 1;
    },
  }),
});

mockInternal('models/User.js', {
  findOne: (query) => {
    const found = state.users.find((u) => {
      if (query.username && u.username !== query.username) return false;
      if (query.role && u.role !== query.role) return false;
      return true;
    }) || null;
    return {
      select: () => ({
        lean: async () => (found ? { ...found } : null),
      }),
      then: (resolve) => resolve(found),
    };
  },
  findByIdAndUpdate: async (id, update) => {
    const idx = state.users.findIndex((u) => u._id === id);
    if (idx === -1) return null;
    if (update.$set) Object.assign(state.users[idx], update.$set);
    if (update.$unset) {
      for (const k of Object.keys(update.$unset)) delete state.users[idx][k];
    }
    return { ...state.users[idx] };
  },
});

mockInternal('models/Project.js', {
  find: (query) => {
    const list = state.projects.filter((p) => {
      if (query.username && p.username !== query.username) return false;
      return true;
    });
    return {
      sort: () => ({
        lean: async () => list.map((p) => ({ ...p })),
      }),
    };
  },
  updateMany: async (filter, update) => {
    let modified = 0;
    for (const p of state.projects) {
      let match = true;
      if (filter._id?.$in && !filter._id.$in.includes(p._id)) match = false;
      if (filter.username && p.username !== filter.username) match = false;
      if (filter.lockedByDowngrade !== undefined && p.lockedByDowngrade !== filter.lockedByDowngrade) match = false;
      if (match && update.$set) {
        Object.assign(p, update.$set);
        modified++;
      }
    }
    return { modifiedCount: modified };
  },
});

mockInternal('models/SubscriptionTransaction.js', {
  create: async (doc) => {
    const row = { _id: `tx_${state.transactions.length + 1}`, createdAt: new Date(), ...doc };
    state.transactions.push(row);
    return row;
  },
  find: (query) => {
    const filtered = state.transactions
      .filter((t) => !query.username || t.username === query.username)
      .sort((a, b) => b.createdAt - a.createdAt);
    return {
      sort: () => ({
        limit: (n) => ({
          lean: async () => filtered.slice(0, n),
        }),
      }),
    };
  },
  findOne: (query) => {
    const filtered = state.transactions
      .filter((t) => !query.username || t.username === query.username)
      .sort((a, b) => b.createdAt - a.createdAt);
    return {
      sort: () => ({
        lean: async () => filtered[0] || null,
      }),
    };
  },
});

const subscriptionService = require('../services/subscriptionService');
const subscriptionController = require('../controllers/subscription');

function makeRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('Subscription Service & Controller', () => {
  beforeEach(() => {
    resetState();
  });

  it('GET /api/subscription/plans returns free and pro plans', () => {
    const res = makeRes();
    subscriptionController.plans({}, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.plans.length, 2);
    assert.equal(res.body.plans[0].id, 'free');
    assert.equal(res.body.plans[1].id, 'pro');
    assert.equal(res.body.plans[1].maxProjects, 5);
  });

  it('requireSubscriptionUser blocks guest users with 403', async () => {
    const req = { user: { username: 'guest_abc12345', role: 'guest', isGuest: true } };
    const res = makeRes();
    let nextCalled = false;
    await subscriptionController.requireSubscriptionUser(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'GUEST_NOT_ALLOWED');
  });

  it('POST /api/subscription/checkout activates Pro and records immutable SubscriptionTransaction', async () => {
    const user = { _id: 'u1', username: 'alice', role: 'user', subscribe: false };
    state.users.push(user);

    const req = {
      dbUser: user,
      body: { paymentMethodId: 'pm_simulated', planId: 'pro', currency: 'USD' },
      headers: { 'user-agent': 'node-test' },
      ip: '127.0.0.1',
    };
    const res = makeRes();
    await subscriptionController.checkout(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.plan, 'pro');
    assert.equal(state.users[0].subscribe, true);
    assert.equal(state.transactions.length, 1);
    assert.equal(state.transactions[0].planFrom, 'free');
    assert.equal(state.transactions[0].planTo, 'pro');
    assert.equal(state.transactions[0].action, 'subscribe');
  });

  it('POST /api/subscription/checkout rejects declined card with 402 PAYMENT_FAILED', async () => {
    const user = { _id: 'u1', username: 'alice', role: 'user', subscribe: false };
    state.users.push(user);

    const req = {
      dbUser: user,
      body: { paymentMethodId: 'pm_declined', planId: 'pro' },
      headers: {},
    };
    const res = makeRes();
    await subscriptionController.checkout(req, res);

    assert.equal(res.statusCode, 402);
    assert.equal(res.body.code, 'PAYMENT_FAILED');
    assert.equal(state.users[0].subscribe, false);
    assert.equal(state.transactions.length, 0);
  });

  it('POST /api/subscription/checkout returns 409 if already subscribed', async () => {
    const user = { _id: 'u1', username: 'alice', role: 'user', subscribe: true };
    const req = { dbUser: user, body: { planId: 'pro' }, headers: {} };
    const res = makeRes();
    await subscriptionController.checkout(req, res);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'ALREADY_SUBSCRIBED');
  });

  it('POST /api/subscription/checkout returns 400 for invalid planId', async () => {
    const user = { _id: 'u1', username: 'alice', role: 'user', subscribe: false };
    const req = { dbUser: user, body: { planId: 'enterprise' }, headers: {} };
    const res = makeRes();
    await subscriptionController.checkout(req, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'INVALID_PLAN');
  });

  it('cancelProSubscription locks excess projects (>2) without deleting them, and re-subscribing unlocks them', async () => {
    const user = { _id: 'u1', username: 'alice', role: 'user', subscribe: true };
    state.users.push(user);
    for (let i = 1; i <= 4; i++) {
      state.projects.push({
        _id: `p${i}`,
        id: `alice_proj_${i}`,
        username: 'alice',
        isActive: true,
        lockedByDowngrade: false,
      });
    }

    const cancelRes = makeRes();
    await subscriptionController.cancel({ dbUser: user, headers: {} }, cancelRes);

    assert.equal(cancelRes.statusCode, 200);
    assert.equal(cancelRes.body.lockedProjects, 2);
    assert.equal(state.projects.length, 4); // None deleted!
    assert.equal(state.projects[0].isActive, true);
    assert.equal(state.projects[1].isActive, true);
    assert.equal(state.projects[2].isActive, false);
    assert.equal(state.projects[2].lockedByDowngrade, true);
    assert.equal(state.projects[3].isActive, false);
    assert.equal(state.projects[3].lockedByDowngrade, true);

    // Now re-subscribe and verify locked projects are reactivated
    await subscriptionService.activateProSubscription(state.users[0], { gateway: 'simulated' });
    assert.equal(state.projects[2].isActive, true);
    assert.equal(state.projects[2].lockedByDowngrade, false);
    assert.equal(state.projects[3].isActive, true);
    assert.equal(state.projects[3].lockedByDowngrade, false);
  });

  it('GET /api/subscription/status and /history return accurate plan limits and audit trail', async () => {
    const user = { _id: 'u1', username: 'alice', role: 'user', subscribe: false };
    state.users.push(user);

    await subscriptionService.activateProSubscription(user, { gateway: 'simulated' });

    const statusRes = makeRes();
    await subscriptionController.status({ dbUser: state.users[0] }, statusRes);
    assert.equal(statusRes.statusCode, 200);
    assert.equal(statusRes.body.plan, 'pro');
    assert.equal(statusRes.body.limits.maxProjects, 5);
    assert.equal(statusRes.body.limits.maxApis, 30);

    const historyRes = makeRes();
    await subscriptionController.history({ dbUser: state.users[0], query: {} }, historyRes);
    assert.equal(historyRes.statusCode, 200);
    assert.equal(historyRes.body.transactions.length, 1);
  });
});
