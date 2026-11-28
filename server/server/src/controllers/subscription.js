require('../opentelemetry/universal-logger');

const User = require('../models/User');
const {
  activateProSubscription,
  cancelProSubscription,
  getSubscriptionHistory,
  getSubscriptionStatus,
  PLAN_LIMITS,
} = require('../services/subscriptionService');

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/subscription/checkout
// Simulates a payment gateway checkout. In production, replace the body of
// processPayment() with a real Stripe / Razorpay charge call.
// ─────────────────────────────────────────────────────────────────────────────
async function checkout(req, res) {
  const user = req.dbUser;  // injected by requireSubscriptionUser middleware
  const { paymentMethodId, planId = 'pro', currency = 'USD' } = req.body;

  // ── Edge case: already subscribed ──────────────────────────
  if (user.subscribe === true) {
    return res.status(409).json({
      success: false,
      code: 'ALREADY_SUBSCRIBED',
      message: 'You are already on the Pro plan.',
      plan: 'pro',
    });
  }

  // ── Edge case: unknown plan ────────────────────────────────
  if (!['pro'].includes(planId)) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_PLAN',
      message: `Plan "${planId}" is not available.`,
    });
  }

  // ── Simulate payment gateway call ─────────────────────────
  // Replace this block with Stripe: stripe.paymentIntents.create(...)
  // or Razorpay: razorpay.orders.create(...)
  let gatewayResult;
  try {
    gatewayResult = await simulateGatewayCharge({
      paymentMethodId,
      amountCents: 0,  // $0 simulated
      currency,
      username: user.username,
      planId,
    });
  } catch (gErr) {
    return res.status(402).json({
      success: false,
      code: 'PAYMENT_FAILED',
      message: gErr.message || 'Payment processing failed. Please try again.',
    });
  }

  // ── Activate subscription in DB ───────────────────────────
  try {
    const result = await activateProSubscription(user, {
      gateway: 'simulated',
      gatewayTransactionId: gatewayResult.transactionId,
      gatewayPayload: gatewayResult,
      ip: req.ip || req.headers['x-forwarded-for'],
      userAgent: req.headers['user-agent'],
    });

    return res.status(200).json({
      success: true,
      message: '🎉 Pro plan activated successfully!',
      plan: 'pro',
      limits: PLAN_LIMITS.pro,
      transactionId: gatewayResult.transactionId,
      user: sanitizeUser(result.user),
    });
  } catch (err) {
    if (err && typeof err === 'object' && err.status) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    console.error('[checkout] DB error:', err.message);
    return res.status(500).json({ success: false, message: 'Internal server error during activation.' });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/subscription/cancel
// ─────────────────────────────────────────────────────────────────────────────
async function cancel(req, res) {
  const user = req.dbUser;

  if (user.subscribe !== true) {
    return res.status(409).json({
      success: false,
      code: 'NOT_SUBSCRIBED',
      message: 'You do not have an active Pro subscription.',
    });
  }

  try {
    const result = await cancelProSubscription(user, {
      ip: req.ip || req.headers['x-forwarded-for'],
      userAgent: req.headers['user-agent'],
    });

    return res.status(200).json({
      success: true,
      message: 'Pro subscription cancelled. You are now on the Free plan.',
      plan: 'free',
      limits: PLAN_LIMITS.free,
      lockedProjects: result.lockedProjects,
      warning: result.warning,
      user: sanitizeUser(result.user),
    });
  } catch (err) {
    if (err && typeof err === 'object' && err.status) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    console.error('[cancel] Error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to cancel subscription.' });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/subscription/status
// Returns current plan, limits, and last transaction info.
// ─────────────────────────────────────────────────────────────────────────────
async function status(req, res) {
  const user = req.dbUser;
  try {
    const info = await getSubscriptionStatus(user);
    return res.status(200).json({ success: true, ...info, user: sanitizeUser(user) });
  } catch (err) {
    console.error('[status] Error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch subscription status.' });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/subscription/history
// Returns full audit trail for the authenticated user.
// ─────────────────────────────────────────────────────────────────────────────
async function history(req, res) {
  const user = req.dbUser;
  const limit = Math.min(parseInt(req.query.limit, 10) || 20, 100);
  try {
    const txs = await getSubscriptionHistory(user.username, { limit });
    return res.status(200).json({ success: true, transactions: txs });
  } catch (err) {
    console.error('[history] Error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch transaction history.' });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/subscription/plans
// Public – lists all available plans and their limits.
// ─────────────────────────────────────────────────────────────────────────────
function plans(req, res) {
  return res.status(200).json({
    success: true,
    plans: [
      {
        id: 'free',
        name: 'Free',
        price: 0,
        currency: 'USD',
        billingPeriod: 'forever',
        ...PLAN_LIMITS.free,
      },
      {
        id: 'pro',
        name: 'Pro Developer',
        price: 0,       // simulated = free; replace with real price in production
        currency: 'USD',
        billingPeriod: 'monthly',
        ...PLAN_LIMITS.pro,
      },
    ],
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// MIDDLEWARE: requireSubscriptionUser
// Loads the full User document from DB (and blocks guests).
// Attach to all /api/subscription/* except /plans.
// ─────────────────────────────────────────────────────────────────────────────
async function requireSubscriptionUser(req, res, next) {
  const jwtUser = req.user;
  if (!jwtUser || jwtUser.isGuest || jwtUser.role === 'guest') {
    return res.status(403).json({
      success: false,
      code: 'GUEST_NOT_ALLOWED',
      message: 'Guest accounts cannot manage subscriptions. Please sign up.',
    });
  }

  try {
    const user = await User.findOne({ username: jwtUser.username }).select('-password').lean();
    if (!user) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }
    req.dbUser = user;
    next();
  } catch (err) {
    console.error('[requireSubscriptionUser] DB error:', err.message);
    return res.status(500).json({ success: false, message: 'Internal server error.' });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────
function sanitizeUser(u) {
  if (!u) return null;
  const { password, __v, ...safe } = u.toObject ? u.toObject() : u;
  return safe;
}

/**
 * Simulated payment gateway.
 * Replace with Stripe/Razorpay in production.
 * Throws on failure.
 */
async function simulateGatewayCharge({ paymentMethodId, amountCents, currency, username, planId }) {
  // Simulate a ~20ms network delay
  await new Promise(r => setTimeout(r, 20));

  // Simulate a card decline if paymentMethodId === 'pm_declined' (for testing)
  if (paymentMethodId === 'pm_declined') {
    throw new Error('Your card was declined. Please use a different payment method.');
  }

  return {
    transactionId: `sim_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 8)}`,
    gateway: 'simulated',
    amountCents,
    currency,
    username,
    planId,
    paidAt: new Date().toISOString(),
    status: 'success',
  };
}

module.exports = { checkout, cancel, status, history, plans, requireSubscriptionUser };
