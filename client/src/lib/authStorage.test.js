import assert from 'node:assert/strict';
import test from 'node:test';

// Minimal Web Storage stubs so the module can run under `node --test`.
function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    _map: map,
  };
}

const localStub = createStorage();
const sessionStub = createStorage();
globalThis.localStorage = localStub;
globalThis.sessionStorage = sessionStub;
globalThis.document = { cookie: 'nomnom_csrf=csrf-999; other=1' };

const {
  clearTokens,
  getAccessToken,
  getCsrfToken,
  getRememberLoginPref,
  parseCookieValue,
  purgeLegacyTokens,
  saveTokens,
  setCsrfToken,
  setRememberLoginPref,
} = await import('./authStorage.js');

test('access token lives only in memory, never in Web Storage', () => {
  clearTokens();
  assert.equal(getAccessToken(), null);
  saveTokens('access-abc', { remember: true });
  assert.equal(getAccessToken(), 'access-abc');
  assert.equal(localStub.getItem('nomnom_access_token'), null);
  assert.equal(sessionStub.getItem('nomnom_access_token'), null);
  assert.equal(localStub.getItem('nomnom_refresh_token'), null);
  assert.equal(sessionStub.getItem('nomnom_refresh_token'), null);
  clearTokens();
  assert.equal(getAccessToken(), null);
});

test('purgeLegacyTokens removes pre-cookie tokens from both storages', () => {
  localStub.setItem('nomnom_access_token', 'old-a');
  localStub.setItem('nomnom_refresh_token', 'old-r');
  sessionStub.setItem('nomnom_access_token', 'old-a2');
  sessionStub.setItem('nomnom_refresh_token', 'old-r2');
  purgeLegacyTokens();
  assert.equal(localStub.getItem('nomnom_access_token'), null);
  assert.equal(localStub.getItem('nomnom_refresh_token'), null);
  assert.equal(sessionStub.getItem('nomnom_access_token'), null);
  assert.equal(sessionStub.getItem('nomnom_refresh_token'), null);
});

test('parseCookieValue and getCsrfToken read the double-submit cookie', () => {
  assert.equal(parseCookieValue('a=1; nomnom_csrf=xyz; b=2', 'nomnom_csrf'), 'xyz');
  assert.equal(parseCookieValue('a=1', 'nomnom_csrf'), null);
  assert.equal(parseCookieValue('', 'nomnom_csrf'), null);
  assert.equal(getCsrfToken(), 'csrf-999');
});

test('CSRF token lives in memory when the cookie is not readable (cross-host)', () => {
  const originalCookie = document.cookie;
  try {
    // Cross-host deployment: the API host-only cookie never appears here.
    document.cookie = '';
    assert.equal(getCsrfToken(), null);
    setCsrfToken('mem-csrf');
    assert.equal(getCsrfToken(), 'mem-csrf');
    saveTokens('access-x', { csrfToken: 'mem-csrf-2' });
    assert.equal(getCsrfToken(), 'mem-csrf-2');
    clearTokens();
    assert.equal(getCsrfToken(), null, 'logout clears the in-memory CSRF token');
  } finally {
    document.cookie = originalCookie;
    clearTokens();
  }
});

test('remember-me preference persists as a plain UI flag', () => {
  setRememberLoginPref(false);
  assert.equal(getRememberLoginPref(), false);
  setRememberLoginPref(true);
  assert.equal(getRememberLoginPref(), true);
});
