const { v4: uuidv4 } = require('uuid');

/**
 * Middleware to assign a unique request ID to each incoming HTTP request.
 * Uses incoming X-Request-Id if valid, otherwise generates a UUID.
 */
module.exports = function requestId(req, res, next) {
  const incoming = req.headers['x-request-id'];
  const id = incoming && typeof incoming === 'string' && incoming.length <= 128 ? incoming : uuidv4();
  req.id = id;
  res.setHeader('X-Request-Id', id);
  next();
};
