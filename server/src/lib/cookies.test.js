import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CSRF_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  assertCookieConfig,
  clearAuthCookies,
  csrfCookieOptions,
  getCookieValue,
  parseCookies,
  refreshCookieOptions,
  resolveCookieSecure,
  resolveSameSite,
  setAuthCookies,
  timingSafeTokenEqual,
} from './cookies.js';

function createResponse() {
  const calls = [];
  return {
    calls,
    cookie(name, value, options) {
      calls.push({ type: 'cookie', name, value, options });
    },
    clearCookie(name, options) {
      calls.push({ type: 'clear', name, options });
    },
  };
}

test('parseCookies reads cookie pairs from the Cookie header', () => {
  assert.deepEqual(parseCookies('a=1; b=hello%20world; empty='), { a: '1', b: 'hello world', empty: '' });
  assert.deepEqual(parseCookies(undefined), {});
  assert.deepEqual(parseCookies(''), {});
  const req = { headers: { cookie: 'nomnom_refresh=abc123' } };
  assert.equal(getCookieValue(req, 'nomnom_refresh'), 'abc123');
  assert.equal(getCookieValue(req, 'missing'), null);
});

test('resolveSameSite honors COOKIE_SAMESITE and defaults to lax', () => {
  assert.equal(resolveSameSite({}), 'lax');
  assert.equal(resolveSameSite({ COOKIE_SAMESITE: 'None' }), 'none');
  assert.equal(resolveSameSite({ COOKIE_SAMESITE: 'strict' }), 'strict');
  assert.equal(resolveSameSite({ COOKIE_SAMESITE: 'bogus' }), 'lax');
});

test('resolveCookieSecure follows env, production, and SameSite=None', () => {
  assert.equal(resolveCookieSecure({}), false);
  assert.equal(resolveCookieSecure({ NODE_ENV: 'production' }), true);
  assert.equal(resolveCookieSecure({ NODE_ENV: 'prod' }), true);
  assert.equal(resolveCookieSecure({ COOKIE_SAMESITE: 'none' }), true);
  assert.equal(resolveCookieSecure({ COOKIE_SECURE: 'true' }), true);
  assert.equal(resolveCookieSecure({ NODE_ENV: 'production', COOKIE_SECURE: 'false' }), false);
});

test('refresh cookie is HttpOnly with auth path and remember-me maxAge', () => {
  const remembered = refreshCookieOptions({ remember: true, env: { NODE_ENV: 'production' } });
  assert.equal(remembered.httpOnly, true);
  assert.equal(remembered.secure, true);
  assert.equal(remembered.sameSite, 'lax');
  assert.equal(remembered.path, '/api/v1/auth');
  assert.equal(remembered.maxAge, 30 * 86400 * 1000);

  const session = refreshCookieOptions({ remember: false, env: {} });
  assert.equal(session.secure, false);
  assert.equal(session.maxAge, 86400 * 1000);
});

test('csrf cookie is JS-readable on the root path', () => {
  const options = csrfCookieOptions({ remember: true, env: {} });
  assert.equal(options.httpOnly, false);
  assert.equal(options.path, '/');
  assert.equal(options.maxAge, 30 * 86400 * 1000);
});

test('setAuthCookies writes refresh (HttpOnly) and csrf cookies', () => {
  const res = createResponse();
  setAuthCookies(res, { refreshToken: 'rt-1', csrfToken: 'csrf-1', remember: true, env: {} });
  assert.equal(res.calls.length, 2);
  const refresh = res.calls.find((c) => c.name === REFRESH_COOKIE_NAME);
  const csrf = res.calls.find((c) => c.name === CSRF_COOKIE_NAME);
  assert.equal(refresh.value, 'rt-1');
  assert.equal(refresh.options.httpOnly, true);
  assert.equal(csrf.value, 'csrf-1');
  assert.equal(csrf.options.httpOnly, false);
});

test('clearAuthCookies expires both cookies with matching paths', () => {
  const res = createResponse();
  clearAuthCookies(res, {});
  assert.equal(res.calls.length, 2);
  const refresh = res.calls.find((c) => c.name === REFRESH_COOKIE_NAME);
  const csrf = res.calls.find((c) => c.name === CSRF_COOKIE_NAME);
  assert.equal(refresh.options.path, '/api/v1/auth');
  assert.equal(csrf.options.path, '/');
});

test('assertCookieConfig refuses COOKIE_SECURE=false in production only', () => {
  assert.throws(
    () => assertCookieConfig({ NODE_ENV: 'production', COOKIE_SECURE: 'false' }),
    (err) => err.code === 'COOKIE_SECURE_DISABLED_IN_PRODUCTION',
  );
  assert.doesNotThrow(() => assertCookieConfig({ NODE_ENV: 'production', COOKIE_SECURE: 'true' }));
  assert.doesNotThrow(() => assertCookieConfig({ NODE_ENV: 'production' }));
  assert.doesNotThrow(() => assertCookieConfig({ NODE_ENV: 'test', COOKIE_SECURE: 'false' }));
  assert.doesNotThrow(() => assertCookieConfig({}));
});

test('timingSafeTokenEqual compares without leaking length mismatches', () => {
  assert.equal(timingSafeTokenEqual('abc', 'abc'), true);
  assert.equal(timingSafeTokenEqual('abc', 'abd'), false);
  assert.equal(timingSafeTokenEqual('abc', 'abcd'), false);
  assert.equal(timingSafeTokenEqual(null, 'abc'), false);
  assert.equal(timingSafeTokenEqual('abc', undefined), false);
});
