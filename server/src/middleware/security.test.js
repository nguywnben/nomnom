import assert from 'node:assert/strict';
import test from 'node:test';

import {
  RATE_LIMIT_TIERS,
  assertCorsConfig,
  createLoginRateLimiter,
  createRateLimiter,
  getAllowedOrigins,
  isOriginAllowed,
  keyByIp,
  keyByIpAndEmail,
  keyByUser,
  resolveTrustProxy,
  securityHeaders,
} from './security.js';

function createResponse() {
  const headers = new Map();
  return {
    headers,
    statusCode: 200,
    payload: null,
    setHeader(name, value) { headers.set(name, value); },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

function hit(limiter, req) {
  const res = createResponse();
  let called = false;
  const result = limiter(req, res, () => { called = true; });
  return {
    res,
    get called() { return called; },
    result,
  };
}

test('security headers block sniffing and framing and set HSTS and CSP', () => {
  const res = createResponse();
  let called = false;
  securityHeaders({}, res, () => { called = true; });
  assert.equal(called, true);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(res.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
  assert.match(res.headers.get('Permissions-Policy'), /camera=\(\)/);
  assert.equal(res.headers.get('Strict-Transport-Security'), 'max-age=31536000; includeSubDomains');
  assert.match(res.headers.get('Content-Security-Policy'), /default-src 'none'/);
  assert.match(res.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
});

test('rate limiter rejects requests beyond the configured window', () => {
  let now = 1_000;
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2, now: () => now, sweepIntervalMs: 0 });
  const req = { ip: '127.0.0.1', headers: {} };
  const first = createResponse();
  const second = createResponse();
  const blocked = createResponse();
  let passes = 0;

  limiter(req, first, () => { passes += 1; });
  limiter(req, second, () => { passes += 1; });
  limiter(req, blocked, () => { passes += 1; });

  assert.equal(passes, 2);
  assert.equal(blocked.statusCode, 429);
  now += 60_001;
  limiter(req, createResponse(), () => { passes += 1; });
  assert.equal(passes, 3);
});

test('rate limiter map is bounded and sweep removes stale entries', () => {
  let now = 1_000;
  const limiter = createRateLimiter({
    windowMs: 1_000, max: 5, now: () => now, maxEntries: 3, sweepIntervalMs: 0,
  });
  for (const ip of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) {
    hit(limiter, { ip, headers: {} });
  }
  assert.equal(limiter.size(), 3);

  // A fourth distinct key evicts the oldest bucket instead of growing unbounded.
  hit(limiter, { ip: '10.0.0.4', headers: {} });
  assert.equal(limiter.size(), 3);
  const again = hit(limiter, { ip: '10.0.0.1', headers: {} });
  assert.equal(again.res.headers.get('RateLimit-Remaining'), '4');

  now += 1_001;
  limiter.cleanup();
  assert.equal(limiter.size(), 0);
});

test('rate limiter supports an async external store hook (e.g. Redis)', async () => {
  const buckets = new Map();
  const store = {
    async increment(storeKey, ttlMs) {
      const entry = buckets.get(storeKey) ?? { count: 0, resetAt: Date.now() + ttlMs };
      entry.count += 1;
      buckets.set(storeKey, entry);
      return entry;
    },
  };
  const limiter = createRateLimiter({ windowMs: 60_000, max: 1, store, sweepIntervalMs: 0 });
  const req = { ip: '127.0.0.9', headers: {} };

  const first = hit(limiter, req);
  await first.result;
  assert.equal(first.called, true);

  const second = hit(limiter, req);
  await second.result;
  assert.equal(second.called, false);
  assert.equal(second.res.statusCode, 429);
});

test('tier keys isolate by ip+email and by authenticated user', () => {
  assert.equal(keyByIp({ ip: '1.2.3.4', headers: {} }), '1.2.3.4');
  assert.equal(
    keyByIpAndEmail({ ip: '1.2.3.4', headers: {}, body: { email: '  A@Example.COM ' } }),
    '1.2.3.4|a@example.com',
  );
  assert.equal(keyByIpAndEmail({ ip: '1.2.3.4', headers: {} }), '1.2.3.4|');
  assert.equal(keyByUser({ ip: '1.2.3.4', headers: {}, auth: { userId: 7 } }), 'user:7');
  assert.equal(keyByUser({ ip: '1.2.3.4', headers: {} }), 'ip:1.2.3.4');
});

test('tiered limiters enforce the audit limits', () => {
  assert.deepEqual(RATE_LIMIT_TIERS.login, { windowMs: 15 * 60 * 1000, max: 10 });
  assert.deepEqual(RATE_LIMIT_TIERS.otpSend, { windowMs: 15 * 60 * 1000, max: 5 });
  assert.deepEqual(RATE_LIMIT_TIERS.otpVerify, { windowMs: 15 * 60 * 1000, max: 10 });
  assert.deepEqual(RATE_LIMIT_TIERS.orders, { windowMs: 5 * 60 * 1000, max: 20 });
  assert.deepEqual(RATE_LIMIT_TIERS.payments, { windowMs: 5 * 60 * 1000, max: 20 });

  const login = createLoginRateLimiter({ now: () => 5_000, sweepIntervalMs: 0 });
  const reqFor = (email) => ({ ip: '9.9.9.9', headers: {}, body: { email } });
  for (let i = 0; i < 10; i += 1) {
    assert.equal(hit(login, reqFor('a@example.com')).called, true);
  }
  const blocked = hit(login, reqFor('a@example.com'));
  assert.equal(blocked.called, false);
  assert.equal(blocked.res.statusCode, 429);
  assert.equal(hit(login, reqFor('other@example.com')).called, true);
});

test('CORS allowlist parses multiple origins and normalizes them', () => {
  assert.deepEqual(
    getAllowedOrigins({ CORS_ORIGIN: 'https://a.example/, https://b.example:8443' }),
    ['https://a.example', 'https://b.example:8443'],
  );
  assert.deepEqual(
    getAllowedOrigins({ CORS_ORIGIN: 'https://a.example,https://a.example/' }),
    ['https://a.example'],
  );
  assert.deepEqual(getAllowedOrigins({}), ['http://localhost:5173']);
  assert.equal(isOriginAllowed('https://a.example', ['https://a.example']), true);
  assert.equal(isOriginAllowed('https://evil.example', ['https://a.example']), false);
});

test('CORS allowlist rejects wildcard, invalid, and production-unset config', () => {
  assert.throws(() => getAllowedOrigins({ CORS_ORIGIN: '*' }), /CORS_ORIGIN/);
  assert.throws(() => getAllowedOrigins({ CORS_ORIGIN: 'https://a.example,*' }), /CORS_ORIGIN/);
  assert.throws(() => getAllowedOrigins({ CORS_ORIGIN: 'not-a-url' }), /CORS_ORIGIN/);
  assert.throws(() => getAllowedOrigins({ CORS_ORIGIN: 'https://a.example/path' }), /CORS_ORIGIN/);
  assert.throws(() => getAllowedOrigins({ CORS_ORIGIN: 'ftp://a.example' }), /CORS_ORIGIN/);
  assert.throws(() => getAllowedOrigins({ NODE_ENV: 'production' }), /CORS_ORIGIN/);
  assert.throws(() => assertCorsConfig({ NODE_ENV: 'production', CORS_ORIGIN: '*' }), /CORS_ORIGIN/);
  assert.doesNotThrow(() => assertCorsConfig({ NODE_ENV: 'production', CORS_ORIGIN: 'https://a.example' }));
});

test('trust proxy resolves from TRUST_PROXY with safe defaults', () => {
  assert.equal(resolveTrustProxy({}), false);
  assert.equal(resolveTrustProxy({ NODE_ENV: 'production' }), 1);
  assert.equal(resolveTrustProxy({ NODE_ENV: 'production', TRUST_PROXY: 'false' }), false);
  assert.equal(resolveTrustProxy({ TRUST_PROXY: '2' }), 2);
  assert.equal(resolveTrustProxy({ TRUST_PROXY: 'true' }), true);
  assert.equal(resolveTrustProxy({ TRUST_PROXY: 'loopback' }), 'loopback');
  assert.throws(() => resolveTrustProxy({ TRUST_PROXY: '-1' }), /TRUST_PROXY/);
  assert.throws(() => resolveTrustProxy({ TRUST_PROXY: 'not a proxy' }), /TRUST_PROXY/);
});
