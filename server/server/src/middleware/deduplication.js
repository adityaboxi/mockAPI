/**
 * Idempotency / Deduplication middleware for mutating requests.
 * Only enforces deduplication when the client explicitly supplies an
 * `Idempotency-Key` or `X-Idempotency-Key` header on POST/PUT/PATCH/DELETE.
 * Uses atomic Redis SET NX EX (single O(1) round-trip) so safe reads (GET/HEAD/OPTIONS)
 * and normal un-keyed requests incur zero Redis overhead.
 */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

module.exports = function deduplication(getRedisClient) {
  const TTL_SECONDS = 60;

  return async function deduplicationMiddleware(req, res, next) {
    if (!MUTATING_METHODS.has(req.method)) {
      return next();
    }

    const idempotencyKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];
    if (!idempotencyKey || typeof idempotencyKey !== 'string') {
      return next();
    }

    const client = typeof getRedisClient === 'function' ? getRedisClient() : getRedisClient;
    if (!client || !client.isOpen) {
      return next();
    }

    const scopedKey = `dedup:${req.method}:${req.path}:${idempotencyKey.trim()}`;
    try {
      const acquired = await client.set(scopedKey, '1', { NX: true, EX: TTL_SECONDS });
      if (!acquired) {
        return res.status(409).json({
          error: 'Duplicate request detected',
          code: 'DUPLICATE_REQUEST',
        });
      }
      return next();
    } catch (err) {
      console.error('[deduplication] Redis error:', err.message);
      return next();
    }
  };
};
