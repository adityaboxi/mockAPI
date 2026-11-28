require('../opentelemetry/universal-logger');

const jwt = require('jsonwebtoken');
const { cleanupGuestUser } = require('../services/guestCleanupService');

async function cleanupGuestSession(req, res) {
  try {
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https' || process.env.COOKIE_SECURE === 'true';
    const sameSite = process.env.COOKIE_SAMESITE || (isHttps ? 'none' : 'lax');
    const isSecure = isHttps;
    const jwtSecret = process.env.JWT_SECRET || 'jwt_default_secret_key';

    let username = req.user?.username;

    // Check payload if username not in req.user (e.g. from navigator.sendBeacon)
    if (!username && req.body) {
      if (typeof req.body === 'object' && req.body.username) {
        username = req.body.username;
      } else if (typeof req.body === 'string') {
        try {
          const parsed = JSON.parse(req.body);
          username = parsed.username;
        } catch (_) {}
      }
    }

    // Check guest_token cookie or header
    if (!username) {
      const guestToken = req.cookies?.guest_token || req.headers['x-guest-token'];
      if (guestToken) {
        try {
          const decoded = jwt.verify(guestToken, jwtSecret);
          if (decoded?.username) {
            username = decoded.username;
          }
        } catch (_) {}
      }
    }

    if (!username) {
      return res.status(400).json({ error: 'Guest username or token required for cleanup' });
    }

    // Ensure the cleanup only targets guest accounts
    if (!username.startsWith('guest_')) {
      return res.status(403).json({ error: 'Only guest sessions can be cleaned up via this endpoint' });
    }

    const result = await cleanupGuestUser(username);

    // Clear guest cookies
    res.clearCookie('guest_token', {
      httpOnly: true,
      secure: isSecure,
      sameSite,
      path: '/',
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error('[cleanupGuestSession] Error:', error.message);
    return res.status(500).json({ error: 'Failed to clean up guest session' });
  }
}

module.exports = cleanupGuestSession;
