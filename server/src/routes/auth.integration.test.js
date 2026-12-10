import 'dotenv/config';
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import bcrypt from 'bcrypt';
import express from 'express';
import pool from '../db/pool.js';
import { hashToken } from '../lib/auth.js';
import { ensureWave5Schema } from '../lib/wave5Schema.js';
import authRoutes from './auth.routes.js';

const GOOD_ORIGIN = 'http://localhost:5173';
process.env.CORS_ORIGIN = process.env.CORS_ORIGIN || GOOD_ORIGIN;

after(async () => {
  await pool.end();
});

async function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/auth', authRoutes);
  app.use((err, _req, res, _next) => {
    const status = err.status ?? 500;
    res.status(status).json({ error: status === 500 ? 'Internal error' : err.message });
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

function parseJar(rawSetCookies) {
  const jar = new Map();
  for (const line of rawSetCookies) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
  return jar;
}

function cookieHeader(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function call(base, path, { method = 'POST', body, jar, csrf, origin = GOOD_ORIGIN, token } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (origin) headers.Origin = origin;
  if (jar) headers.Cookie = cookieHeader(jar);
  if (csrf) headers['X-CSRF-Token'] = csrf;
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const payload = await res.json().catch(() => ({}));
  const rawSetCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return { status: res.status, payload, rawSetCookies, jar: parseJar(rawSetCookies) };
}

async function createUser(label) {
  const email = `auth_it_${label}_${Date.now()}@example.com`;
  const passwordHash = await bcrypt.hash('password123', 10);
  const [result] = await pool.query(
    `INSERT INTO users (email, password_hash, full_name, primary_role, status)
     VALUES (?, ?, 'Auth IT', 'customer', 'active')`,
    [email, passwordHash],
  );
  const userId = result.insertId;
  await pool.query('INSERT INTO user_roles (user_id, role) VALUES (?, ?)', [userId, 'customer']);
  return { userId, email };
}

async function deleteUser(userId) {
  await pool.query('DELETE FROM refresh_tokens WHERE user_id = ?', [userId]);
  await pool.query('DELETE FROM user_roles WHERE user_id = ?', [userId]);
  await pool.query('DELETE FROM users WHERE id = ?', [userId]);
}

test('refresh cookie flow: attributes, CSRF/Origin gates, rotation, replay revocation, logout', async () => {
  await ensureWave5Schema(pool);
  const { server, base } = await startTestServer();
  const { userId, email } = await createUser('flow');
  try {
    // 1) Login: access token in JSON, refresh token ONLY in HttpOnly cookie.
    const login = await call(base, '/api/v1/auth/login', {
      body: { email, password: 'password123', rememberMe: false },
    });
    assert.equal(login.status, 200, JSON.stringify(login.payload));
    assert.ok(login.payload.accessToken, 'login returns an access token');
    assert.equal(login.payload.refreshToken, undefined, 'login must not return refreshToken in JSON');
    const refreshSetCookie = login.rawSetCookies.find((l) => l.startsWith('nomnom_refresh='));
    assert.ok(refreshSetCookie, 'login sets nomnom_refresh');
    assert.match(refreshSetCookie, /HttpOnly/);
    assert.match(refreshSetCookie, /Path=\/api\/v1\/auth/);
    assert.match(refreshSetCookie, /SameSite=Lax/i);
    const csrfSetCookie = login.rawSetCookies.find((l) => l.startsWith('nomnom_csrf='));
    assert.ok(csrfSetCookie && !/HttpOnly/.test(csrfSetCookie), 'CSRF cookie must be JS-readable');
    const jar1 = login.jar;
    const oldRefresh = jar1.get('nomnom_refresh');
    assert.ok(oldRefresh);
    assert.equal(login.payload.csrfToken, jar1.get('nomnom_csrf'), 'login JSON carries the CSRF token for cross-host clients');

    // 2) Refresh without CSRF header → 403.
    const noCsrf = await call(base, '/api/v1/auth/refresh', { body: {}, jar: jar1 });
    assert.equal(noCsrf.status, 403);

    // 3) Refresh with wrong CSRF token → 403.
    const badCsrf = await call(base, '/api/v1/auth/refresh', { body: {}, jar: jar1, csrf: 'wrong-token' });
    assert.equal(badCsrf.status, 403);

    // 4) Refresh with valid CSRF but foreign Origin → 403.
    const badOrigin = await call(base, '/api/v1/auth/refresh', {
      body: {},
      jar: jar1,
      csrf: jar1.get('nomnom_csrf'),
      origin: 'https://evil.example',
    });
    assert.equal(badOrigin.status, 403);

    // 5) Valid refresh rotates the token and preserves rememberMe=false (1-day TTL).
    const refreshed = await call(base, '/api/v1/auth/refresh', {
      body: {},
      jar: jar1,
      csrf: jar1.get('nomnom_csrf'),
    });
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.payload));
    assert.ok(refreshed.payload.accessToken);
    assert.equal(refreshed.payload.refreshToken, undefined);
    const jar2 = refreshed.jar;
    assert.equal(refreshed.payload.csrfToken, jar2.get('nomnom_csrf'), 'refresh JSON carries the rotated CSRF token');
    assert.notEqual(jar2.get('nomnom_refresh'), oldRefresh, 'refresh token must rotate');
    const [tokenRows] = await pool.query(
      'SELECT token_hash, revoked_at, is_remembered FROM refresh_tokens WHERE user_id = ? ORDER BY id',
      [userId],
    );
    assert.equal(tokenRows.length, 2);
    assert.ok(tokenRows[0].revoked_at, 'old token revoked after rotation');
    assert.equal(tokenRows[1].revoked_at, null);
    assert.equal(Number(tokenRows[1].is_remembered), 0, 'rememberMe=false preserved across rotation');

    // 6) New access token works.
    const me = await call(base, '/api/v1/auth/me', { method: 'GET', jar: jar2, token: refreshed.payload.accessToken });
    assert.equal(me.status, 200);

    // 7) Replaying the just-rotated token hits the grace window: 401, but the
    // successor session must survive (concurrent-tab race, not theft).
    const replayJar = new Map([
      ['nomnom_refresh', oldRefresh],
      ['nomnom_csrf', jar2.get('nomnom_csrf')],
    ]);
    const replay = await call(base, '/api/v1/auth/refresh', {
      body: {},
      jar: replayJar,
      csrf: jar2.get('nomnom_csrf'),
    });
    assert.equal(replay.status, 401);
    const afterGraceReplay = await call(base, '/api/v1/auth/refresh', {
      body: {},
      jar: jar2,
      csrf: jar2.get('nomnom_csrf'),
    });
    assert.equal(afterGraceReplay.status, 200, 'grace-window replay must not revoke the successor session');
    const jar2b = afterGraceReplay.jar;

    // 7b) Once the revocation is older than the grace window, replay is treated
    // as theft: 401 and ALL sessions revoked.
    await pool.query(
      'UPDATE refresh_tokens SET revoked_at = NOW() - INTERVAL 31 SECOND WHERE token_hash = ?',
      [hashToken(oldRefresh)],
    );
    const staleReplay = await call(base, '/api/v1/auth/refresh', {
      body: {},
      jar: new Map([
        ['nomnom_refresh', oldRefresh],
        ['nomnom_csrf', jar2b.get('nomnom_csrf')],
      ]),
      csrf: jar2b.get('nomnom_csrf'),
    });
    assert.equal(staleReplay.status, 401);
    const afterReplay = await call(base, '/api/v1/auth/refresh', {
      body: {},
      jar: jar2b,
      csrf: jar2b.get('nomnom_csrf'),
    });
    assert.equal(afterReplay.status, 401, 'stale replay must revoke the newest session too');
    const [activeRows] = await pool.query(
      'SELECT id FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL',
      [userId],
    );
    assert.equal(activeRows.length, 0);

    // 8) Logout requires CSRF, then clears cookies.
    const login2 = await call(base, '/api/v1/auth/login', {
      body: { email, password: 'password123', rememberMe: true },
    });
    assert.equal(login2.status, 200);
    const jar3 = login2.jar;

    // 8b) CSRF recovery: with only the refresh cookie (CSRF cookie evicted or
    // never readable cross-host), GET /auth/csrf issues a usable token.
    const csrfRecovery = await call(base, '/api/v1/auth/csrf', {
      method: 'GET',
      jar: new Map([['nomnom_refresh', jar3.get('nomnom_refresh')]]),
    });
    assert.equal(csrfRecovery.status, 200, JSON.stringify(csrfRecovery.payload));
    assert.ok(csrfRecovery.payload.csrfToken);
    assert.equal(csrfRecovery.payload.csrfToken, csrfRecovery.jar.get('nomnom_csrf'));
    const recoveredJar = new Map([
      ['nomnom_refresh', jar3.get('nomnom_refresh')],
      ['nomnom_csrf', csrfRecovery.payload.csrfToken],
    ]);

    const logoutNoCsrf = await call(base, '/api/v1/auth/logout', { body: {}, jar: jar3 });
    assert.equal(logoutNoCsrf.status, 403);
    const logout = await call(base, '/api/v1/auth/logout', {
      body: {},
      jar: recoveredJar,
      csrf: recoveredJar.get('nomnom_csrf'),
    });
    assert.equal(logout.status, 200);
    assert.ok(
      logout.rawSetCookies.some((l) => l.startsWith('nomnom_refresh=') && /Max-Age=0|Expires=Thu, 01 Jan 1970/.test(l)),
      'logout clears the refresh cookie',
    );
  } finally {
    await deleteUser(userId);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('two concurrent refreshes with the same token: one rotates, grace 401 for the other, session survives', async () => {
  await ensureWave5Schema(pool);
  const { server, base } = await startTestServer();
  const { userId, email } = await createUser('race');
  try {
    const login = await call(base, '/api/v1/auth/login', {
      body: { email, password: 'password123' },
    });
    assert.equal(login.status, 200);
    const jar = login.jar;
    const attempt = () => call(base, '/api/v1/auth/refresh', {
      body: {},
      jar,
      csrf: jar.get('nomnom_csrf'),
    });
    const results = await Promise.all([attempt(), attempt()]);
    const statuses = results.map((r) => r.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 401], `expected one rotation + one grace 401, got ${JSON.stringify(results.map((r) => r.payload))}`);
    const winner = results.find((r) => r.status === 200);
    const again = await call(base, '/api/v1/auth/refresh', {
      body: {},
      jar: winner.jar,
      csrf: winner.jar.get('nomnom_csrf'),
    });
    assert.equal(again.status, 200, 'winning session must survive the losing tab');
  } finally {
    await deleteUser(userId);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('suspended user loses API access on the next call', async () => {
  await ensureWave5Schema(pool);
  const { server, base } = await startTestServer();
  const { userId, email } = await createUser('suspended');
  try {
    const login = await call(base, '/api/v1/auth/login', {
      body: { email, password: 'password123' },
    });
    assert.equal(login.status, 200);
    const before = await call(base, '/api/v1/auth/me', { method: 'GET', token: login.payload.accessToken });
    assert.equal(before.status, 200);

    await pool.query('UPDATE users SET status = ? WHERE id = ?', ['suspended', userId]);
    const after = await call(base, '/api/v1/auth/me', { method: 'GET', token: login.payload.accessToken });
    assert.equal(after.status, 401, 'suspended user must be rejected immediately');
  } finally {
    await deleteUser(userId);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
