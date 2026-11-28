
require('../opentelemetry/universal-logger');  // <-- Add this line FIRST

const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const User = require('../models/User');

async function guestSession(req, res) {
  try {
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https' || process.env.COOKIE_SECURE === 'true';
    const sameSite = process.env.COOKIE_SAMESITE || (isHttps ? 'none' : 'lax');
    const isSecure = isHttps;
    const jwtSecret = process.env.JWT_SECRET || 'jwt_default_secret_key';
    const jwtExpiry = process.env.JWT_EXPIRY || '24h';
    const cookieMaxAge = parseInt(process.env.COOKIE_MAX_AGE, 10) || 24 * 60 * 60 * 1000;

    // Check if an active guest session already exists
    const existingToken = req.cookies?.guest_token || (req.headers['x-guest-token'] ? req.headers['x-guest-token'] : null);
    if (existingToken) {
      try {
        const decoded = jwt.verify(existingToken, jwtSecret);
        if (decoded?.username) {
          const existingUser = await User.findOne({ username: decoded.username, role: 'guest' })
            .select('-password')
            .lean();
          if (existingUser) {
            return res.json({
              success: true,
              token: existingToken,
              role: 'guest',
              subscribe: false,
              user: {
                id: existingUser._id.toString(),
                username: existingUser.username,
                name: existingUser.name || 'Guest User',
                role: 'guest',
                isGuest: true,
                subscribe: false,
                noofProjects: existingUser.noofProjects || 0,
              },
              message: 'Existing guest session resumed',
            });
          }
        }
      } catch (_) {
        // Token invalid/expired - proceed to create fresh guest session
      }
    }

    // Only clear token if explicit guest request
    if (!req.cookies?.token) {
      res.clearCookie('token', {
        httpOnly: true,
        secure: isSecure,
        sameSite,
        path: '/',
      });
    }

    const sessionId = Math.random().toString(36).substring(2, 10);
    const guestUsername = `guest_${sessionId}`;

    const guestUser = await User.create({
      username: guestUsername,
      email: `${guestUsername}@guest.mockapi.internal`,
      password: uuidv4(),
      name: 'Guest User',
      role: 'guest',
      isGuest: true,
      subscribe: false,
      noofProjects: 0,
    });

    const guestToken = jwt.sign(
      {
        id: guestUser._id.toString(),
        username: guestUsername,
        role: 'guest',
        isGuest: true,
        sessionId,
      },
      jwtSecret,
      { expiresIn: jwtExpiry }
    );

    res.cookie('guest_token', guestToken, {
      httpOnly: true,
      secure: isSecure,
      sameSite,
      maxAge: cookieMaxAge,
      path: '/',
    });

    return res.json({
      success: true,
      token: guestToken,
      role: 'guest',
      subscribe: false,
      user: {
        id: guestUser._id.toString(),
        username: guestUsername,
        name: 'Guest User',
        role: 'guest',
        isGuest: true,
        subscribe: false,
        noofProjects: 0,
      },
      message: 'Guest session created',
    });
  } catch (error) {
    console.error('Guest session error:', error.message);
    return res.status(500).json({ error: 'Failed to create guest session' });
  }
}

module.exports = guestSession;