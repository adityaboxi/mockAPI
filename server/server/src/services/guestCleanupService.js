require('../opentelemetry/universal-logger');

const User = require('../models/User');
const Project = require('../models/Project');
const ProjectApiHistory = require('../models/ProjectApiHistory');
const SystemEventLog = require('../models/SystemEventLog');
const RequestJoinProject = require('../models/RequestJoinProject');
const TeamLatency = require('../models/TeamLatency');
const ProjectLatency = require('../models/ProjectLatency');
const BlockedIP = require('../models/BlockedIP');
const ApiCallLog = require('../models/ApiCallLog');
const { connectRedis } = require('../config/redis');
const { clearProjectMockDefinitions } = require('../utils/redisMock');
const projectQueue = require('../queues/projectQueue');

/**
 * Completely purges a guest user and all associated projects, APIs, Redis routes, and worker containers.
 * @param {string} username - Guest username (must have role === 'guest')
 */
async function cleanupGuestUser(username) {
  if (!username) return { success: false, error: 'Username required' };

  try {
    const user = await User.findOne({ username, role: 'guest' });
    if (!user) {
      // Idempotent: already cleaned up or not a guest
      return { success: true, message: 'No guest user found to clean up' };
    }

    // 1. Find all projects created by this guest
    const projects = await Project.find({ username }).lean();

    for (const project of projects) {
      const projectId = project.id;
      const invCode = project.invitationCode;

      // Cascade deletion in MongoDB
      await Promise.all([
        ProjectApiHistory.deleteMany({ $or: [{ projectID: projectId }, { projectCode: invCode }] }),
        SystemEventLog.deleteMany({ projectId }),
        RequestJoinProject.deleteMany({ invitationCode: invCode }),
        TeamLatency.deleteMany({ project_id: projectId }),
        ProjectLatency.deleteMany({ project_id: projectId }),
        BlockedIP.deleteMany({ project_id: projectId }),
        ApiCallLog.deleteMany({ project_id: projectId }),
        Project.deleteOne({ id: projectId }),
      ]);

      // Clear Redis mock definitions
      try {
        await clearProjectMockDefinitions(projectId);
      } catch (e) {
        console.warn(`[guestCleanup] Redis mock clear error for ${projectId}:`, e.message);
      }

      // Invalidate invitation & member caches
      try {
        const client = await connectRedis();
        if (client && client.isOpen) {
          if (invCode) await client.del(`invitation:${invCode}`);
          await client.del(`user:projects:${username}`);
          await client.del(`user_apis:${username}`);
          await client.del(`dashboard:${username}`);
          await client.del(`verify:${username}:${projectId}`);
        }
      } catch (e) {
        console.warn(`[guestCleanup] Redis cache invalidate error for ${projectId}:`, e.message);
      }

      // Enqueue worker container teardown
      try {
        await projectQueue.add(
          'delete',
          {
            action: 'delete',
            projectId,
          },
          {
            jobId: `delete_${projectId}_${Date.now()}`,
          }
        );
      } catch (e) {
        console.warn(`[guestCleanup] Container delete queue warning for ${projectId}:`, e.message);
      }
    }

    // 2. Delete the guest User record
    await User.deleteOne({ username, role: 'guest' });

    // 3. Clear Redis user caches
    try {
      const client = await connectRedis();
      if (client && client.isOpen) {
        await client.del(`user_profile:${user._id}`);
        await client.del(`user_profile:${username}`);
      }
    } catch (_) {}

    console.log(`[guestCleanup] Successfully purged guest session and resources for ${username}`);
    return { success: true, message: `Guest session for ${username} cleaned up` };
  } catch (error) {
    console.error(`[guestCleanup] Failed to clean up guest session for ${username}:`, error.message);
    return { success: false, error: error.message };
  }
}

/**
 * Sweeps and purges any abandoned guest accounts older than maxAgeMs (default 2 hours).
 */
async function sweepStaleGuestAccounts(maxAgeMs = 2 * 60 * 60 * 1000) {
  try {
    const threshold = new Date(Date.now() - maxAgeMs);
    const staleGuests = await User.find({
      role: 'guest',
      createdAt: { $lt: threshold },
    }).select('username').lean();

    if (staleGuests.length > 0) {
      console.log(`[guestCleanup] Found ${staleGuests.length} stale guest session(s) to purge`);
      for (const g of staleGuests) {
        await cleanupGuestUser(g.username);
      }
    }
  } catch (err) {
    console.warn('[guestCleanup] Periodic sweep warning:', err.message);
  }
}

module.exports = { cleanupGuestUser, sweepStaleGuestAccounts };
