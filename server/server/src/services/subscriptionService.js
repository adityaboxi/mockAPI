require('../opentelemetry/universal-logger');

const User = require('../models/User');
const Project = require('../models/Project');
const SubscriptionTransaction = require('../models/SubscriptionTransaction');
const { connectRedis } = require('../config/redis');
const { v4: uuidv4 } = require('uuid');

const PLAN_LIMITS = {
  guest: { maxProjects: 1, maxApis: 5, maxVersions: 5, aiCalls: 0, label: 'Guest' },
  free: { maxProjects: 2, maxApis: 10, maxVersions: 10, aiCalls: 5, label: 'Free' },
  pro: { maxProjects: 5, maxApis: 30, maxVersions: 20, aiCalls: Infinity, label: 'Pro Developer' },
};

/**
 * Returns the PLAN_LIMITS row for a user document or role string.
 */
function getPlanLimits(userOrRole) {
  const role = typeof userOrRole === 'string' ? userOrRole : (userOrRole?.role || 'free');
  if (role === 'guest') return PLAN_LIMITS.guest;
  if (typeof userOrRole !== 'string' && userOrRole?.subscribe === true) return PLAN_LIMITS.pro;
  return PLAN_LIMITS.free;
}

/**
 * Invalidate all cached data for a user so dashboards & project lists
 * immediately reflect the new subscription state.
 */
async function invalidateUserCache(username, userId) {
  try {
    const client = await connectRedis();
    if (!client || !client.isOpen) return;
    const keys = [
      `user:projects:${username}`,
      `user_apis:${username}`,
      `dashboard:${username}`,
      `user_profile:${userId || username}`,
      `user_profile:${username}`,
      `subscription:${username}`,
    ];
    await Promise.all(keys.map(k => client.del(k)));
  } catch (_) {}
}

/**
 * Core: activate Pro subscription.
 * Writes an immutable SubscriptionTransaction row and updates User.
 * Returns { success, transaction, user }.
 */
async function activateProSubscription(user, { gateway = 'simulated', gatewayTransactionId = null, gatewayPayload = null, ip = null, userAgent = null } = {}) {
  if (!user) throw new Error('User document required');
  if (user.isGuest || user.role === 'guest') {
    throw new Object({ status: 403, message: 'Guest accounts cannot subscribe' });
  }
  if (user.subscribe === true) {
    throw new Object({ status: 409, message: 'Already subscribed to Pro' });
  }

  const txId = gatewayTransactionId || `sim_${uuidv4().replace(/-/g, '').substring(0, 20)}`;
  const now = new Date();

  const tx = await SubscriptionTransaction.create({
    userId: user._id,
    username: user.username,
    planFrom: 'free',
    planTo: 'pro',
    action: 'subscribe',
    gateway,
    gatewayTransactionId: txId,
    gatewayPayload,
    amountCents: 0,  // simulated = free
    currency: 'USD',
    status: 'success',
    subscribedAt: now,
    expiresAt: null,
    ip,
    userAgent,
  });

  const updatedUser = await User.findByIdAndUpdate(
    user._id,
    {
      $set: {
        subscribe: true,
        subscriptionUpdatedAt: now,
        subscriptionTxId: txId,
      },
    },
    { new: true, select: '-password' }
  );

  // Reactivate any projects that were locked by a previous downgrade
  await Project.updateMany(
    { username: user.username, lockedByDowngrade: true },
    { $set: { isActive: true, lockedByDowngrade: false } }
  );

  await invalidateUserCache(user.username, user._id.toString());

  return { success: true, transaction: tx, user: updatedUser };
}

/**
 * Core: cancel Pro subscription.
 * When a user has more projects than the free limit allows, we do NOT delete them —
 * we simply lock them (isActive = false) and store a note. They can reactivate by re-subscribing.
 */
async function cancelProSubscription(user, { ip = null, userAgent = null } = {}) {
  if (!user) throw new Error('User document required');
  if (user.subscribe !== true) {
    throw new Object({ status: 409, message: 'Not currently subscribed' });
  }

  const FREE_MAX = PLAN_LIMITS.free.maxProjects;
  const now = new Date();

  const tx = await SubscriptionTransaction.create({
    userId: user._id,
    username: user.username,
    planFrom: 'pro',
    planTo: 'free',
    action: 'unsubscribe',
    gateway: 'none',
    status: 'success',
    subscribedAt: null,
    expiresAt: now,
    ip,
    userAgent,
  });

  // Lock excess projects instead of deleting them
  const allProjects = await Project.find({ username: user.username }).sort({ createdAt: 1 }).lean();
  const excessProjects = allProjects.slice(FREE_MAX);
  if (excessProjects.length > 0) {
    await Project.updateMany(
      { _id: { $in: excessProjects.map(p => p._id) } },
      { $set: { isActive: false, lockedByDowngrade: true } }
    );
  }

  const updatedUser = await User.findByIdAndUpdate(
    user._id,
    {
      $set: {
        subscribe: false,
        subscriptionUpdatedAt: now,
      },
      $unset: { subscriptionTxId: 1 },
    },
    { new: true, select: '-password' }
  );

  await invalidateUserCache(user.username, user._id.toString());

  return {
    success: true,
    transaction: tx,
    user: updatedUser,
    lockedProjects: excessProjects.length,
    warning:
      excessProjects.length > 0
        ? `${excessProjects.length} project(s) were locked because they exceed the Free plan limit of ${FREE_MAX}. Re-subscribe to reactivate them.`
        : null,
  };
}

/**
 * Fetch the full subscription history for a user (most recent first).
 */
async function getSubscriptionHistory(username, { limit = 20 } = {}) {
  return SubscriptionTransaction.find({ username })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
}

/**
 * Returns current plan info (limits + history) for a user.
 */
async function getSubscriptionStatus(user) {
  const limits = getPlanLimits(user);
  const latestTx = await SubscriptionTransaction.findOne({ username: user.username })
    .sort({ createdAt: -1 })
    .lean();

  return {
    plan: user.role === 'guest' ? 'guest' : (user.subscribe ? 'pro' : 'free'),
    limits,
    isGuest: user.role === 'guest',
    subscribedAt: latestTx?.subscribedAt || null,
    expiresAt: latestTx?.expiresAt || null,
    lastTransactionId: latestTx?.gatewayTransactionId || null,
    lastAction: latestTx?.action || null,
  };
}

module.exports = {
  PLAN_LIMITS,
  getPlanLimits,
  activateProSubscription,
  cancelProSubscription,
  getSubscriptionHistory,
  getSubscriptionStatus,
  invalidateUserCache,
};
