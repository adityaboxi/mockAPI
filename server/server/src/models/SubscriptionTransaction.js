require('../opentelemetry/universal-logger');

const mongoose = require('mongoose');

/**
 * SubscriptionTransaction
 * Immutable audit log of every payment / plan change event.
 * Never delete records — only write new ones.
 */
const subscriptionTransactionSchema = new mongoose.Schema(
  {
    // ─── Identity ─────────────────────────────────────────────
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: 'User',
      index: true,
    },
    username: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },

    // ─── Plan Transition ──────────────────────────────────────
    planFrom: {
      type: String,
      enum: ['free', 'pro', 'guest'],
      required: true,
    },
    planTo: {
      type: String,
      enum: ['free', 'pro', 'guest'],
      required: true,
    },

    // ─── Action Type ──────────────────────────────────────────
    action: {
      type: String,
      enum: ['subscribe', 'unsubscribe', 'upgrade', 'downgrade', 'refund', 'trial_start', 'trial_end'],
      required: true,
      index: true,
    },

    // ─── Payment Gateway (simulated / Stripe / Razorpay) ──────
    gateway: {
      type: String,
      enum: ['simulated', 'stripe', 'razorpay', 'none'],
      default: 'simulated',
    },
    gatewayTransactionId: {
      type: String,
      default: null,
      index: true,
    },
    gatewayPayload: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    // ─── Amount ───────────────────────────────────────────────
    amountCents: {
      type: Number,
      default: 0,            // 0 = simulated free; real: in smallest currency unit
    },
    currency: {
      type: String,
      default: 'USD',
      uppercase: true,
    },

    // ─── Status ───────────────────────────────────────────────
    status: {
      type: String,
      enum: ['pending', 'success', 'failed', 'refunded', 'cancelled'],
      default: 'success',
      index: true,
    },
    failureReason: {
      type: String,
      default: null,
    },

    // ─── Subscription Period ─────────────────────────────────
    subscribedAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      default: null,          // null = no expiry (lifetime / active)
    },

    // ─── Context ──────────────────────────────────────────────
    ip: { type: String, default: null },
    userAgent: { type: String, default: null },
    metadata: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  {
    timestamps: true,       // createdAt = exact transaction time
    versionKey: false,
    collection: 'subscription_transactions',
  }
);

// Compound index for quick user plan history lookup
subscriptionTransactionSchema.index({ username: 1, createdAt: -1 });
subscriptionTransactionSchema.index({ status: 1, action: 1 });

module.exports =
  mongoose.models.SubscriptionTransaction ||
  mongoose.model('SubscriptionTransaction', subscriptionTransactionSchema);
