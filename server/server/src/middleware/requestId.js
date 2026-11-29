const { v4: uuidv4 } = require('uuid');
/**
 * Middleware to assign a unique request ID to each incoming HTTP request.
 * If the client provides an `X-Request-Id` header, it will be used; otherwise a new UUID is generated.
 * The ID is stored on `req.id` and added to response headers.
 */
module.exports = function requestId(req, res, next) {
  const incoming = req.headers['x-request-id'];
  const id = incoming && typeof incoming === 'string' ? incoming : uuidv4();
  req.id = id;
  res.setHeader('X-Request-Id', id);
  next();
};
