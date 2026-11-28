require('../opentelemetry/universal-logger');  // <-- Add this line FIRST

const User = require('../models/User');
const { activateProSubscription } = require('../services/subscriptionService');

async function subscribe(req, res) {
  const username = req.user?.username;
  const isGuest = req.user?.isGuest || req.user?.role === 'guest';

  if (!username) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  if (isGuest) {
    return res.status(403).json({ error: 'Guest accounts cannot subscribe. Please register or log in first.' });
  }

  try {
    const existingUser = await User.findOne({ username });
    if (!existingUser) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (existingUser.subscribe === true) {
      return res.status(200).json({
        success: true,
        message: 'Already subscribed',
        subscribe: true,
      });
    }

    const { user, transaction } = await activateProSubscription(existingUser, {
      gateway: 'simulated',
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.status(200).json({
      success: true,
      message: 'Subscription activated',
      subscribe: true,
      transactionId: transaction.gatewayTransactionId,
      user: { id: user._id, username: user.username, subscribe: user.subscribe },
    });
  } catch (error) {
    if (error?.status) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Subscription error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = subscribe;