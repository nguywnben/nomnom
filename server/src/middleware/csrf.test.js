import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getAllowedOrigins,
  isOriginAllowed,
  requireAllowedOrigin,
  requireCookieAuthCsrf,
} from './csrf.js';

function createResponse() {
  return {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

function run(middleware, req) {
  const res = createResponse();
  let called = false;
  middleware(req, res, () => {
    called = true;
  });
  return { res, called };
}

const withEnv = { CORS_ORIGIN: 'http://localhost:5173, https://app.nomnom.example' };

test('getAllowedOrigins parses the comma-separated CORS_ORIGIN allowlist', () => {
  assert.deepEqual(getAllowedOrigins(withEnv), ['http://localhost:5173', 'https://app.nomnom.example']);
  assert.deepEqual(getAllowedOrigins({}), ['http://localhost:5173']);
  assert.equal(isOriginAllowed('https://app.nomnom.example', ['https://app.nomnom.example']), true);
  assert.equal(isOriginAllowed('https://evil.example', ['https://app.nomnom.example']), false);
});

test('requireCookieAuthCsrf allows matching cookie + header from an allowed origin', () => {
  const prev = process.env.CORS_ORIGIN;
  process.env.CORS_ORIGIN = withEnv.CORS_ORIGIN;
  try {
    const { called } = run(requireCookieAuthCsrf, {
      headers: {
        origin: 'https://app.nomnom.example',
        cookie: 'nomnom_csrf=token-123',
        'x-csrf-token': 'token-123',
      },
    });
    assert.equal(called, true);
  } finally {
    if (prev === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = prev;
  }
});

test('requireCookieAuthCsrf rejects missing or mismatched CSRF tokens with 403', () => {
  const prev = process.env.CORS_ORIGIN;
  process.env.CORS_ORIGIN = withEnv.CORS_ORIGIN;
  try {
    for (const headers of [
      { origin: 'http://localhost:5173', cookie: 'nomnom_csrf=token-123' },
      { origin: 'http://localhost:5173', 'x-csrf-token': 'token-123' },
      { origin: 'http://localhost:5173', cookie: 'nomnom_csrf=token-123', 'x-csrf-token': 'wrong' },
      { origin: 'http://localhost:5173' },
    ]) {
      const { res, called } = run(requireCookieAuthCsrf, { headers });
      assert.equal(called, false);
      assert.equal(res.statusCode, 403);
    }
  } finally {
    if (prev === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = prev;
  }
});

test('requireCookieAuthCsrf rejects a missing Origin even with a valid token', () => {
  const prev = process.env.CORS_ORIGIN;
  process.env.CORS_ORIGIN = withEnv.CORS_ORIGIN;
  try {
    const { res, called } = run(requireCookieAuthCsrf, {
      headers: {
        cookie: 'nomnom_csrf=token-123',
        'x-csrf-token': 'token-123',
      },
    });
    assert.equal(called, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.payload.code, 'CSRF_ORIGIN_REJECTED');
  } finally {
    if (prev === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = prev;
  }
});

test('requireCookieAuthCsrf rejects a disallowed Origin even with a valid token', () => {
  const prev = process.env.CORS_ORIGIN;
  process.env.CORS_ORIGIN = withEnv.CORS_ORIGIN;
  try {
    const { res, called } = run(requireCookieAuthCsrf, {
      headers: {
        origin: 'https://evil.example',
        cookie: 'nomnom_csrf=token-123',
        'x-csrf-token': 'token-123',
      },
    });
    assert.equal(called, false);
    assert.equal(res.statusCode, 403);
  } finally {
    if (prev === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = prev;
  }
});

test('requireAllowedOrigin passes without Origin but rejects a bad one', () => {
  const prev = process.env.CORS_ORIGIN;
  process.env.CORS_ORIGIN = withEnv.CORS_ORIGIN;
  try {
    assert.equal(run(requireAllowedOrigin, { headers: {} }).called, true);
    const bad = run(requireAllowedOrigin, { headers: { origin: 'https://evil.example' } });
    assert.equal(bad.called, false);
    assert.equal(bad.res.statusCode, 403);
  } finally {
    if (prev === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = prev;
  }
});
