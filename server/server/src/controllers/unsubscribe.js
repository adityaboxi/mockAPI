require('../opentelemetry/universal-logger');  // <-- Add this line FIRST

const User = require('../models/User');
const { cancelProSubscription } = require('../services/subscriptionService');

async function unsubscribe(req, res) {
  const username = req.user?.username;
  if (!username) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const user = await User.findOne({ username });
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (user.subscribe === false) {
      return res.status(400).json({ error: 'Not subscribed' });
    }

    const result = await cancelProSubscription(user, {
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.status(200).json({
      success: true,
      message: 'Subscription cancelled',
      subscribe: false,
      lockedProjects: result.lockedProjects,
      warning: result.warning,
    });
  } catch (error) {
    if (error?.status) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Unsubscription error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = unsubscribe;