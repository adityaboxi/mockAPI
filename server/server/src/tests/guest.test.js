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
  joinRequests: [],
  teamLatencies: [],
  projectLatencies: [],
  blockedIps: [],
  apiCallLogs: [],
  deletedRedisKeys: [],
  removedContainers: [],
};

function resetState() {
  for (const key of Object.keys(state)) state[key] = [];
}

// Minimal HS256 JWT stub for tests if jsonwebtoken isn't installed on host
const jwtStub = {
  sign(payload, secret) {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
    return `${header}.${body}.${sig}`;
  },
  verify(token, secret) {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('Invalid token');
    const [header, body, sig] = parts;
    const expected = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
    if (sig !== expected) throw new Error('Invalid signature');
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  },
};

const originalLoad = Module._load;
const stubbedModules = {
  jsonwebtoken: jwtStub,
  uuid: { v4: () => 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
};

Module._load = function (request) {
  if (stubbedModules[request]) return stubbedModules[request];
  return originalLoad.apply(this, arguments);
};

function mockInternal(relPathFromSrc, exportsObj) {
  const abs = path.resolve(__dirname, '..', relPathFromSrc);
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exportsObj };
}

mockInternal('opentelemetry/universal-logger.js', {});
mockInternal('config/redis.js', {
  connectRedis: async () => ({
    isOpen: true,
    exists: async () => 0,
    setEx: async () => 'OK',
    del: async (k) => {
      state.deletedRedisKeys.push(k);
      return 1;
    },
    keys: async () => [],
  }),
});
mockInternal('queues/projectQueue.js', { add: async () => ({ id: 'job1' }) });
mockInternal('utils/redisMock.js', {
  clearProjectMockDefinitions: async () => {},
  deleteMockDefinition: async () => {},
  removeProjectContainer: async (id) => { state.removedContainers.push(id); },
});

mockInternal('models/User.js', {
  create: async (doc) => {
    const user = { _id: `u_${state.users.length + 1}`, createdAt: new Date(), ...doc };
    state.users.push(user);
    return user;
  },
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
      lean: async () => (found ? { ...found } : null),
    };
  },
  findOneAndUpdate: async (filter, update) => {
    const user = state.users.find((u) => {
      if (filter.username && u.username !== filter.username) return false;
      if (filter.$or) {
        const ltCond = filter.$or.find((c) => c.noofProjects?.$lt !== undefined);
        if (ltCond && !(u.noofProjects < ltCond.noofProjects.$lt)) return false;
      }
      return true;
    });
    if (!user) return null;
    if (update.$inc?.noofProjects) {
      user.noofProjects = (user.noofProjects || 0) + update.$inc.noofProjects;
    }
    return { ...user };
  },
  deleteOne: async (filter) => {
    const before = state.users.length;
    state.users = state.users.filter((u) => u.username !== filter.username);
    return { deletedCount: before - state.users.length };
  },
  find: (filter) => ({
    select: () => ({
      lean: async () => state.users.filter((u) => {
        if (filter.role && u.role !== filter.role) return false;
        if (filter.createdAt?.$lt && !(u.createdAt < filter.createdAt.$lt)) return false;
        return true;
      }),
    }),
  }),
});

mockInternal('models/Project.js', {
  create: async (doc) => {
    const proj = { _id: `p_${state.projects.length + 1}`, ...doc };
    state.projects.push(proj);
    return proj;
  },
  findOne: (query) => ({
    lean: async () => state.projects.find((p) => {
      if (query.id && p.id !== query.id) return false;
      if (query.invitationCode && p.invitationCode !== query.invitationCode) return false;
      return true;
    }) || null,
  }),
  find: (query) => ({
    lean: async () => state.projects.filter((p) => !query.username || p.username === query.username),
  }),
  deleteOne: async (filter) => {
    const idx = state.projects.findIndex((p) => {
      if (filter._id) return p._id === filter._id;
      if (filter.id) return p.id === filter.id;
      if (filter.username) return p.username === filter.username;
      return false;
    });
    if (idx === -1) return { deletedCount: 0 };
    state.projects.splice(idx, 1);
    return { deletedCount: 1 };
  },
  deleteMany: async (filter) => {
    const before = state.projects.length;
    state.projects = state.projects.filter((p) => p.username !== filter.username);
    return { deletedCount: before - state.projects.length };
  },
  updateMany: async () => ({ modifiedCount: 0 }),
});

const makeSimpleModel = (arrName) => ({
  create: async (doc) => {
    const item = { _id: `${arrName}_${state[arrName].length + 1}`, ...doc };
    state[arrName].push(item);
    return item;
  },
  deleteOne: async (filter) => {
    const idx = state.projects.findIndex((p) => {
      if (filter._id) return p._id === filter._id;
      if (filter.id) return p.id === filter.id;
      if (filter.username) return p.username === filter.username;
      return false;
    });
    if (idx === -1) return { deletedCount: 0 };
    state.projects.splice(idx, 1);
    return { deletedCount: 1 };
  },
  deleteMany: async (filter) => {
    const before = state[arrName].length;
    state[arrName] = state[arrName].filter((item) => {
      if (filter.username && item.username === filter.username) return false;
      if (filter.requestedBy && item.requestedBy === filter.requestedBy) return false;
      if (filter.projectID?.$in && filter.projectID.$in.includes(item.projectID)) return false;
      if (filter.projectId?.$in && filter.projectId.$in.includes(item.projectId)) return false;
      if (filter.projectId && item.projectId === filter.projectId) return false;
      if (filter.project_id && item.project_id === filter.project_id) return false;
      return true;
    });
    return { deletedCount: before - state[arrName].length };
  },
});

class MockProjectApiHistory {
  constructor(doc) {
    Object.assign(this, doc);
  }
  async save() {
    const item = { _id: `histories_${state.histories.length + 1}`, ...this };
    state.histories.push(item);
    return item;
  }
  static async create(doc) {
    return new MockProjectApiHistory(doc).save();
  }
  static async deleteMany(filter) {
    const before = state.histories.length;
    state.histories = state.histories.filter((item) => {
      if (filter.projectID?.$in && filter.projectID.$in.includes(item.projectID)) return false;
      return true;
    });
    return { deletedCount: before - state.histories.length };
  }
}

mockInternal('models/ProjectApiHistory.js', MockProjectApiHistory);
mockInternal('models/SystemEventLog.js', makeSimpleModel('eventLogs'));
mockInternal('models/RequestJoinProject.js', makeSimpleModel('joinRequests'));
mockInternal('models/TeamLatency.js', makeSimpleModel('teamLatencies'));
mockInternal('models/ProjectLatency.js', makeSimpleModel('projectLatencies'));
mockInternal('models/BlockedIP.js', makeSimpleModel('blockedIps'));
mockInternal('models/ApiCallLog.js', makeSimpleModel('apiCallLogs'));

const guestSession = require('../controllers/guest_session');
const createProject = require('../controllers/create_project');
const cleanupGuestSession = require('../controllers/cleanup_guest_session');
const { sweepStaleGuestAccounts } = require('../services/guestCleanupService');
const { authenticateToken, requireRegisteredUser } = require('../middleware/auth');

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    cookies: {},
    clearedCookies: [],
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    cookie(k, v) { this.cookies[k] = v; return this; },
    clearCookie(k) { this.clearedCookies.push(k); return this; },
  };
}

describe('Guest Session, Project Limits & Cascade Cleanup', () => {
  beforeEach(() => resetState());

  it('POST /api/guest-session creates a real guest User in DB and signs JWT', async () => {
    const res = makeRes();
    await guestSession({ cookies: {}, headers: {} }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.role, 'guest');
    assert.ok(res.body.user.username.startsWith('guest_'));
    assert.equal(state.users.length, 1);
    assert.equal(state.users[0].isGuest, true);
    assert.ok(res.cookies.guest_token);
  });

  it('Guest can create 1 project and is blocked on 2nd project with 403', async () => {
    const sessionRes = makeRes();
    await guestSession({ cookies: {}, headers: {} }, sessionRes);
    const guestUsername = sessionRes.body.user.username;

    // 1st project succeeds
    const res1 = makeRes();
    await createProject({ user: { username: guestUsername, role: 'guest' }, body: { projectname: 'FirstGuestProj' } }, res1);
    assert.equal(res1.statusCode, 201);
    assert.equal(state.projects.length, 1);

    // 2nd project is blocked with 403
    const res2 = makeRes();
    await createProject({ user: { username: guestUsername, role: 'guest' }, body: { projectname: 'SecondGuestProj' } }, res2);
    assert.equal(res2.statusCode, 403);
    assert.match(res2.body.error, /Guest accounts can create only 1 workspace/);
  });

  it('requireRegisteredUser blocks guest users from protected endpoints', () => {
    const res = makeRes();
    let nextCalled = false;
    requireRegisteredUser({ user: { username: 'guest_1234', role: 'guest', isGuest: true } }, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
  });

  it('authenticateToken populates req.user from guest_token cookie', () => {
    const token = jwtStub.sign({ id: 'u_1', username: 'guest_xyz', role: 'guest', isGuest: true }, 'jwt_default_secret_key');
    const req = { headers: {}, cookies: { guest_token: token } };
    authenticateToken(req, makeRes(), () => {});
    assert.equal(req.user.username, 'guest_xyz');
    assert.equal(req.user.isGuest, true);
  });

  it('POST /api/guest-session/cleanup deletes guest user, projects, and cascaded records', async () => {
    const sessionRes = makeRes();
    await guestSession({ cookies: {}, headers: {} }, sessionRes);
    const guestUsername = sessionRes.body.user.username;

    await createProject({ user: { username: guestUsername, role: 'guest' }, body: { projectname: 'TempProj' } }, makeRes());
    const projId = state.projects[0].id;
    state.eventLogs.push({ _id: 'e1', projectId: projId });
    state.apiCallLogs.push({ _id: 'a1', project_id: projId });

    const cleanupRes = makeRes();
    await cleanupGuestSession(
      { user: { username: guestUsername }, body: {}, cookies: {}, headers: {} },
      cleanupRes
    );

    assert.equal(cleanupRes.statusCode, 200);
    assert.equal(state.users.length, 0);
    assert.equal(state.projects.length, 0);
    assert.equal(state.eventLogs.length, 0);
    assert.equal(state.apiCallLogs.length, 0);
    assert.ok(cleanupRes.clearedCookies.includes('guest_token'));
  });

  it('cleanupGuestSession rejects non-guest usernames with 403', async () => {
    const res = makeRes();
    await cleanupGuestSession({ user: { username: 'alice' }, body: {}, cookies: {}, headers: {} }, res);
    assert.equal(res.statusCode, 403);
  });

  it('sweepStaleGuestAccounts purges expired guest accounts older than 2h', async () => {
    const oldDate = new Date(Date.now() - 3 * 60 * 60 * 1000);
    state.users.push({ _id: 'u_old', username: 'guest_old', role: 'guest', createdAt: oldDate });
    state.users.push({ _id: 'u_new', username: 'guest_new', role: 'guest', createdAt: new Date() });

    await sweepStaleGuestAccounts();
    assert.equal(state.users.length, 1);
    assert.equal(state.users[0].username, 'guest_new');
  });
});
