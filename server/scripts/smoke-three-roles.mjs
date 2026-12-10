import assert from 'node:assert/strict';

const baseUrl = String(process.env.NOMNOM_API_URL || 'http://localhost:3000/api/v1').replace(/\/$/, '');
const healthUrl = process.env.NOMNOM_HEALTH_URL || `${new URL(baseUrl).origin}/api/health`;
const password = process.env.NOMNOM_DEMO_PASSWORD;
const webOrigin = process.env.NOMNOM_WEB_ORIGIN || 'http://localhost:5173';

if (!password) {
  throw new Error('Set NOMNOM_DEMO_PASSWORD before running the three-role smoke test.');
}

const accounts = {
  admin: process.env.NOMNOM_ADMIN_EMAIL || 'admin@nomnom.local',
  customer: process.env.NOMNOM_CUSTOMER_EMAIL || 'khachhang@nomnom.local',
  merchant: process.env.NOMNOM_MERCHANT_EMAIL || 'nhahang@nomnom.local',
};

function parseSetCookies(response) {
  const raw = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  const jar = new Map();
  for (const line of raw) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
  return { jar, raw };
}

function cookieHeader(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function request(path, { token, method = 'GET', body, jar } = {}) {
  const headers = {
    Accept: 'application/json',
    ...(body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(jar ? { Cookie: cookieHeader(jar), Origin: webOrigin } : {}),
  };
  if (jar?.has('nomnom_csrf')) {
    headers['X-CSRF-Token'] = jar.get('nomnom_csrf');
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5000),
  });
  const payload = await response.json().catch(() => ({}));
  const { jar: setCookies, raw } = parseSetCookies(response);
  return { response, payload, setCookies, rawSetCookies: raw };
}

async function login(email, expectedRole) {
  const { response, payload, setCookies, rawSetCookies } = await request('/auth/login', {
    method: 'POST',
    body: { email, password, rememberMe: false },
  });
  assert.equal(response.status, 200, `Login ${expectedRole} failed: ${payload.error || response.status}`);
  assert.ok(payload.accessToken, `${expectedRole} login did not return an access token`);
  assert.equal(payload.refreshToken, undefined, `${expectedRole} login must not return a refresh token in JSON`);
  assert.ok(payload.user?.roles?.includes(expectedRole), `${email} is missing role ${expectedRole}`);
  const refreshSetCookie = rawSetCookies.find((line) => line.startsWith('nomnom_refresh='));
  assert.ok(refreshSetCookie, `${expectedRole} login did not set the refresh cookie`);
  assert.match(refreshSetCookie, /HttpOnly/, `${expectedRole} refresh cookie must be HttpOnly`);
  assert.match(refreshSetCookie, /Path=\/api\/v1\/auth/, `${expectedRole} refresh cookie path mismatch`);
  assert.ok(setCookies.has('nomnom_csrf'), `${expectedRole} login did not set the CSRF cookie`);
  return { accessToken: payload.accessToken, jar: setCookies };
}

async function refresh(session) {
  const { response, payload, setCookies } = await request('/auth/refresh', {
    method: 'POST',
    body: {},
    jar: session.jar,
  });
  assert.equal(response.status, 200, `Refresh failed: ${payload.error || response.status}`);
  assert.ok(payload.accessToken, 'Refresh did not return an access token');
  assert.equal(payload.refreshToken, undefined, 'Refresh must not return a refresh token in JSON');
  const nextRefresh = setCookies.get('nomnom_refresh');
  assert.ok(nextRefresh, 'Refresh did not rotate the refresh cookie');
  assert.notEqual(nextRefresh, session.jar.get('nomnom_refresh'), 'Refresh token was not rotated');
  session.jar = setCookies;
  session.accessToken = payload.accessToken;
}

async function expectStatus(label, path, token, expectedStatus) {
  const { response, payload } = await request(path, { token });
  assert.equal(
    response.status,
    expectedStatus,
    `${label}: expected ${expectedStatus}, received ${response.status} (${payload.error || 'no error message'})`,
  );
}

const sessions = [];
try {
  const healthResponse = await fetch(healthUrl, { signal: AbortSignal.timeout(5000) });
  assert.equal(healthResponse.status, 200, 'API health check failed');

  const admin = await login(accounts.admin, 'admin');
  const customer = await login(accounts.customer, 'customer');
  const merchant = await login(accounts.merchant, 'merchant');
  sessions.push(admin, customer, merchant);

  await refresh(customer);

  await expectStatus('Admin overview', '/admin/overview', admin.accessToken, 200);
  await expectStatus('Customer order history', '/me/orders', customer.accessToken, 200);
  await expectStatus('Merchant restaurant', '/merchant/me/restaurant', merchant.accessToken, 200);
  await expectStatus('Merchant orders', '/merchant/me/orders', merchant.accessToken, 200);
  await expectStatus('Customer blocked from admin', '/admin/overview', customer.accessToken, 403);
  await expectStatus('Merchant blocked from admin', '/admin/overview', merchant.accessToken, 403);
  await expectStatus('Customer blocked from merchant orders', '/merchant/me/orders', customer.accessToken, 403);

  console.log('Three-role smoke test passed: Admin, Customer, Merchant and cross-role authorization.');
} finally {
  await Promise.allSettled(sessions.map((session) => request('/auth/logout', {
    method: 'POST',
    body: {},
    jar: session.jar,
  })));
}
