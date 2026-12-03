// bullmq-worker/utils/aiUtils.js
require('../opentelemetry/universal-logger');  // <-- Add this line FIRST
const crypto = require('crypto');

const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

function sortObjectKeys(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sortObjectKeys);
  return Object.keys(obj).sort().reduce((sorted, key) => {
    sorted[key] = sortObjectKeys(obj[key]);
    return sorted;
  }, {});
}

function getCacheKey(payload) {
  const sortedPayload = sortObjectKeys(payload);
  const jsonStr = JSON.stringify(sortedPayload);
  const hash = crypto.createHash('md5').update(jsonStr).digest('hex');
  return `ai:response:${hash}`;
}

/**
 * Extracts normalized urlPath, pathParams, and queryParams from an AI/user URL string.
 * Supports full URLs (e.g. "https://api.example.com/v1/users/:id?limit=10"),
 * paths with leading slashes ("/api/users/{id}"), or relative paths ("users/:id").
 */
function parseUrlComponents(rawUrlPath, existingPathParams = [], existingQueryParams = []) {
  const pathParamMap = new Map(
    (Array.isArray(existingPathParams) ? existingPathParams : [])
      .filter((p) => p && p.key)
      .map((p) => [String(p.key).trim(), String(p.value ?? '')])
  );

  const queryParamMap = new Map(
    (Array.isArray(existingQueryParams) ? existingQueryParams : [])
      .filter((q) => q && q.key)
      .map((q) => [String(q.key).trim(), String(q.value ?? '')])
  );

  let detectedProtocol = null;
  let working = typeof rawUrlPath === 'string' ? rawUrlPath.trim() : '';

  if (/^https?:\/\//i.test(working)) {
    try {
      const parsed = new URL(working);
      detectedProtocol = parsed.protocol.replace(':', '').toLowerCase();
      working = `${parsed.pathname}${parsed.search}`;
    } catch (_) {
      working = working.replace(/^https?:\/\/[^/]+/i, '');
    }
  }

  // Split query string if present
  const [rawPathPart, rawQueryPart] = working.split('?');
  if (rawQueryPart) {
    const sp = new URLSearchParams(rawQueryPart);
    for (const [k, v] of sp.entries()) {
      const cleanK = k.trim();
      if (cleanK && !queryParamMap.has(cleanK)) {
        queryParamMap.set(cleanK, v || 'sample');
      }
    }
  }

  // Normalize {param} -> :param and trim leading/trailing slashes
  let cleanPath = (rawPathPart || '')
    .replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, ':$1')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/+/g, '/');

  // Extract :param placeholders in path order
  const pathParams = [];
  const seenPathKeys = new Set();
  const paramMatches = cleanPath.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g);
  for (const m of paramMatches) {
    const key = m[1];
    if (!seenPathKeys.has(key)) {
      seenPathKeys.add(key);
      pathParams.push({
        key,
        value: pathParamMap.get(key) || (key.toLowerCase().includes('id') ? '101' : 'sample'),
      });
    }
  }

  const queryParams = Array.from(queryParamMap.entries()).map(([key, value]) => ({ key, value }));

  return {
    detectedProtocol,
    urlPath: cleanPath,
    pathParams,
    queryParams,
  };
}

/**
 * Extracts method, URL path, path params, query params, auth, and domain from natural language prompt.
 */
function parseDescriptionIntent(userInput = {}) {
  const prompt = String(userInput?.geminiInput || '').trim();
  const lower = prompt.toLowerCase();

  // Detect HTTP method from prompt (or fall back to userInput.method)
  const methodMatch = prompt.match(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/i);
  let method = methodMatch ? methodMatch[1].toUpperCase() : null;
  if (!method) {
    if (/\b(create|add|submit|register|login|checkout|upload|send)\b/i.test(lower)) method = 'POST';
    else if (/\b(update|edit|modify|replace)\b/i.test(lower)) method = 'PUT';
    else if (/\b(patch|partial)\b/i.test(lower)) method = 'PATCH';
    else if (/\b(delete|remove|cancel)\b/i.test(lower)) method = 'DELETE';
    else method = (userInput?.method || 'GET').toUpperCase();
  }

  // Detect explicit URL or path in prompt (e.g. "/api/v1/users/:id?active=true" or "https://.../orders/:orderId")
  const fullUrlMatch = prompt.match(/https?:\/\/[^\s"'`<>]+/i);
  const pathMatch = prompt.match(/(?:^|\s)(\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]+)/);
  const relativeParamPathMatch = prompt.match(/\b([a-zA-Z0-9_-]+(?:\/(?::[a-zA-Z_][a-zA-Z0-9_]*|\{[a-zA-Z_][a-zA-Z0-9_]*\}|[a-zA-Z0-9_-]+))+)\b/);

  let rawUrl = '';
  if (fullUrlMatch) rawUrl = fullUrlMatch[0];
  else if (pathMatch) rawUrl = pathMatch[1];
  else if (relativeParamPathMatch) rawUrl = relativeParamPathMatch[1];
  else if (userInput?.urlPath) rawUrl = userInput.urlPath;

  const parsedUrl = parseUrlComponents(rawUrl, userInput?.pathParams, userInput?.queryParams);

  // Extract query param hints from prose like "query params page, limit" or "with filter & sort"
  const queryHintsMatch = prompt.match(/query\s*(?:params?|parameters?)\s*(?:like|such as|:)?\s*([a-zA-Z0-9_,&\s]+)/i);
  if (queryHintsMatch && parsedUrl.queryParams.length === 0) {
    const rawKeys = queryHintsMatch[1]
      .split(/[,&\s]+/)
      .map((s) => s.trim())
      .filter((s) => s && !['and', 'or', 'with', 'returning', 'for'].includes(s.toLowerCase()) && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(s));
    for (const k of rawKeys.slice(0, 5)) {
      parsedUrl.queryParams.push({
        key: k,
        value: k.toLowerCase().includes('page') ? '1' : k.toLowerCase().includes('limit') ? '10' : 'value',
      });
    }
  }

  const wantsAuth = /\b(auth|bearer|jwt|token|api[\s_-]?key|protected|private)\b/i.test(lower);
  const wantsApiKey = /\bapi[\s_-]?key\b/i.test(lower);

  return {
    method,
    protocol: parsedUrl.detectedProtocol || userInput?.protocol || 'http',
    urlPath: parsedUrl.urlPath,
    pathParams: parsedUrl.pathParams,
    queryParams: parsedUrl.queryParams,
    wantsAuth,
    wantsApiKey,
    prompt,
    lower,
  };
}

function generateSampleResponse(userInput) {
  const intent = parseDescriptionIntent(userInput);
  const inputStr = `${intent.lower} ${intent.urlPath.toLowerCase()}`;

  // Domain 1: Authentication / User Login / Registration
  if (inputStr.includes('auth') || inputStr.includes('login') || inputStr.includes('signup') || inputStr.includes('register') || inputStr.includes('profile')) {
    const isSignup = inputStr.includes('signup') || inputStr.includes('register');
    const isProfile = inputStr.includes('profile') || intent.method === 'GET';
    const defaultPath = isProfile ? 'api/v1/users/:userId' : (isSignup ? 'api/v1/auth/register' : 'api/v1/auth/login');
    const urlInfo = parseUrlComponents(intent.urlPath || defaultPath, intent.pathParams, intent.queryParams);

    return {
      protocol: intent.protocol,
      method: intent.method || (isProfile ? 'GET' : 'POST'),
      urlPath: urlInfo.urlPath,
      pathParams: urlInfo.pathParams,
      queryParams: urlInfo.queryParams,
      requestBody: (intent.method === 'GET' || intent.method === 'DELETE') ? null : (isSignup ? {
        username: 'alex_developer',
        email: 'alex.dev@example.com',
        password: 'SuperSecretPassword123!',
        fullName: 'Alex Morgan',
      } : {
        email: 'alex.dev@example.com',
        password: 'SuperSecretPassword123!',
      }),
      responseBody: {
        status: 'success',
        token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjY0ZjEwYTkyIiwiZXhwIjoxNzk5OTk5OTk5fQ.sample_signature',
        user: {
          id: 'usr_98a76bc12f',
          username: 'alex_developer',
          email: 'alex.dev@example.com',
          role: 'developer',
          createdAt: new Date().toISOString(),
        },
      },
      isAuthEnabled: isProfile || intent.wantsAuth,
      authScheme: intent.wantsApiKey ? 'ApiKeyAuth' : 'BearerAuth',
      latency: 80,
      rateLimit: 60,
      headers: [{ key: 'Content-Type', value: 'application/json' }],
      responseHeaders: [{ key: 'X-RateLimit-Remaining', value: '59' }],
      cookies: [],
      expectedToken: (isProfile || intent.wantsAuth) && !intent.wantsApiKey ? 'mock_bearer_token_123' : '',
      expectedApiKey: intent.wantsApiKey ? 'mock_live_sec_key_99482' : '',
      includeAIResponse: false,
      statusCode: isSignup ? 201 : 200,
    };
  }

  // Domain 2: E-Commerce / Orders / Checkout / Payments / Products
  if (inputStr.includes('order') || inputStr.includes('checkout') || inputStr.includes('cart') || inputStr.includes('product') || inputStr.includes('pay') || inputStr.includes('stripe')) {
    const defaultPath = intent.method === 'GET' ? 'api/v1/products/:productId' : 'api/v1/orders/checkout';
    const urlInfo = parseUrlComponents(intent.urlPath || defaultPath, intent.pathParams, intent.queryParams);

    return {
      protocol: intent.protocol,
      method: intent.method || 'POST',
      urlPath: urlInfo.urlPath,
      pathParams: urlInfo.pathParams,
      queryParams: urlInfo.queryParams,
      requestBody: ['GET', 'HEAD', 'DELETE'].includes(intent.method) ? null : {
        items: [
          { productId: 'prod_901', name: 'Wireless Noise Canceling Headphones', quantity: 1, unitPrice: 199.99 },
          { productId: 'prod_442', name: 'USB-C Fast Charging Cable (2m)', quantity: 2, unitPrice: 14.50 },
        ],
        currency: 'USD',
        paymentMethod: 'pm_card_visa',
      },
      responseBody: {
        orderId: 'ord_2026_883921',
        status: 'confirmed',
        subtotal: 228.99,
        tax: 18.32,
        total: 247.31,
        currency: 'USD',
        paymentStatus: 'succeeded',
        estimatedDelivery: new Date(Date.now() + 86400000 * 3).toISOString().split('T')[0],
      },
      isAuthEnabled: true,
      authScheme: intent.wantsApiKey ? 'ApiKeyAuth' : 'BearerAuth',
      latency: 120,
      rateLimit: 60,
      headers: [{ key: 'Content-Type', value: 'application/json' }],
      responseHeaders: [{ key: 'X-Order-Status', value: 'processed' }],
      cookies: [],
      expectedToken: intent.wantsApiKey ? '' : 'mock_bearer_token_123',
      expectedApiKey: intent.wantsApiKey ? 'mock_live_sec_key_99482' : '',
      includeAIResponse: false,
      statusCode: intent.method === 'POST' ? 201 : 200,
    };
  }

  // Domain 3: Analytics / Metrics / Dashboard
  if (inputStr.includes('analytic') || inputStr.includes('metric') || inputStr.includes('stat') || inputStr.includes('report')) {
    const urlInfo = parseUrlComponents(
      intent.urlPath || 'api/v1/analytics/overview',
      intent.pathParams,
      intent.queryParams.length > 0 ? intent.queryParams : [
        { key: 'range', value: '30d' },
        { key: 'interval', value: 'daily' },
      ]
    );

    return {
      protocol: intent.protocol,
      method: intent.method || 'GET',
      urlPath: urlInfo.urlPath,
      pathParams: urlInfo.pathParams,
      queryParams: urlInfo.queryParams,
      requestBody: null,
      responseBody: {
        timeRange: 'last_30_days',
        totalRequests: 1428590,
        averageLatencyMs: 34.8,
        successRatePercentage: 99.94,
        metrics: [
          { date: '2026-08-30', requests: 48200, p95Latency: 52 },
          { date: '2026-08-31', requests: 51300, p95Latency: 49 },
        ],
      },
      isAuthEnabled: true,
      authScheme: 'ApiKeyAuth',
      latency: 60,
      rateLimit: 120,
      headers: [{ key: 'X-API-Key', value: 'mock_live_sec_key_99482' }],
      responseHeaders: [{ key: 'Cache-Control', value: 'public, max-age=60' }],
      cookies: [],
      expectedToken: '',
      expectedApiKey: 'mock_live_sec_key_99482',
      includeAIResponse: false,
      statusCode: 200,
    };
  }

  // Default General Purpose REST API Blueprint — preserves parsed URL, method, path/query params
  const slugWords = intent.lower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !['create', 'build', 'make', 'describe', 'endpoint', 'mock', 'api', 'with', 'for', 'the', 'and', 'returning', 'that', 'this', 'from', 'into', 'get', 'post', 'put', 'patch', 'delete'].includes(w));
  const inferredResource = slugWords.length > 0 ? slugWords.slice(0, 2).join('/') : 'resources';
  const defaultPath = intent.urlPath || `api/v1/${inferredResource}`;
  const urlInfo = parseUrlComponents(defaultPath, intent.pathParams, intent.queryParams);

  const method = ALLOWED_METHODS.includes(intent.method) ? intent.method : 'GET';
  return {
    protocol: intent.protocol,
    method,
    urlPath: urlInfo.urlPath,
    pathParams: urlInfo.pathParams,
    queryParams: urlInfo.queryParams,
    requestBody: userInput?.requestBody || (['POST', 'PUT', 'PATCH'].includes(method) ? {
      name: 'Sample Entity',
      description: intent.prompt ? intent.prompt.slice(0, 120) : 'Mock resource payload',
      isActive: true,
    } : null),
    responseBody: userInput?.responseBody || {
      id: 'res_67a89b02f1',
      endpoint: `/${urlInfo.urlPath}`,
      status: method === 'DELETE' ? 'deleted' : 'active',
      createdAt: new Date().toISOString(),
      data: {
        count: 1,
        items: [{ id: 1, title: 'Sample Item', active: true }],
      },
    },
    isAuthEnabled: Boolean(userInput?.isAuthEnabled || intent.wantsAuth),
    authScheme: intent.wantsApiKey ? 'ApiKeyAuth' : (userInput?.authScheme || 'BearerAuth'),
    latency: userInput?.latency || 50,
    rateLimit: userInput?.rateLimit || 60,
    headers: Array.isArray(userInput?.headers) && userInput.headers.length > 0 ? userInput.headers : [{ key: 'Content-Type', value: 'application/json' }],
    responseHeaders: Array.isArray(userInput?.responseHeaders) ? userInput.responseHeaders : [],
    cookies: Array.isArray(userInput?.cookies) ? userInput.cookies : [],
    expectedToken: userInput?.expectedToken || '',
    expectedApiKey: userInput?.expectedApiKey || '',
    includeAIResponse: Boolean(userInput?.includeAIResponse),
    statusCode: userInput?.statusCode || (method === 'POST' ? 201 : 200),
  };
}

function buildFinalResponse(aiResponse, userInput = {}) {
  const safeAi = aiResponse && typeof aiResponse === 'object' ? aiResponse : {};
  const rawMethod = String(safeAi.method ?? userInput.method ?? 'GET').toUpperCase();
  const method = ALLOWED_METHODS.includes(rawMethod) ? rawMethod : 'GET';

  const parsedUrl = parseUrlComponents(
    safeAi.urlPath ?? userInput.urlPath ?? 'api/v1/endpoint',
    Array.isArray(safeAi.pathParams) ? safeAi.pathParams : userInput.pathParams,
    Array.isArray(safeAi.queryParams) ? safeAi.queryParams : userInput.queryParams
  );

  const rawProtocol = String(safeAi.protocol ?? parsedUrl.detectedProtocol ?? userInput.protocol ?? 'http').toLowerCase();
  const protocol = ['http', 'https'].includes(rawProtocol) ? rawProtocol : 'http';

  const rawStatus = Number(safeAi.statusCode ?? userInput.statusCode ?? 200);
  const statusCode = Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599 ? rawStatus : 200;

  return {
    protocol,
    method,
    urlPath: parsedUrl.urlPath || 'api/v1/endpoint',
    pathParams: parsedUrl.pathParams,
    queryParams: parsedUrl.queryParams,
    requestBody: safeAi.requestBody !== undefined ? safeAi.requestBody : (userInput.requestBody ?? null),
    responseBody: safeAi.responseBody !== undefined ? safeAi.responseBody : (userInput.responseBody ?? null),
    isAuthEnabled: typeof safeAi.isAuthEnabled === 'boolean' ? safeAi.isAuthEnabled : Boolean(userInput.isAuthEnabled),
    authScheme: safeAi.authScheme ?? userInput.authScheme ?? 'BearerAuth',
    latency: Math.max(0, typeof safeAi.latency === 'number' ? safeAi.latency : (Number(userInput.latency) || 0)),
    rateLimit: Math.max(0, typeof safeAi.rateLimit === 'number' ? safeAi.rateLimit : (Number(userInput.rateLimit) || 0)),
    headers: Array.isArray(safeAi.headers) ? safeAi.headers : (userInput.headers || []),
    responseHeaders: Array.isArray(safeAi.responseHeaders) ? safeAi.responseHeaders : (userInput.responseHeaders || []),
    cookies: Array.isArray(safeAi.cookies) ? safeAi.cookies : (userInput.cookies || []),
    expectedToken: safeAi.expectedToken ?? userInput.expectedToken ?? '',
    expectedApiKey: safeAi.expectedApiKey ?? userInput.expectedApiKey ?? '',
    includeAIResponse: typeof safeAi.includeAIResponse === 'boolean' ? safeAi.includeAIResponse : Boolean(userInput.includeAIResponse),
    statusCode,
  };
}

module.exports = {
  getCacheKey,
  buildFinalResponse,
  generateSampleResponse,
  parseUrlComponents,
  parseDescriptionIntent,
};
