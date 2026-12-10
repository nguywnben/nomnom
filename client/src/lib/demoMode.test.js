import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { isDemoModeEnabled } from './demoMode.js';

test('isDemoModeEnabled is true only for the exact string "true"', () => {
  assert.equal(isDemoModeEnabled('true'), true);
  assert.equal(isDemoModeEnabled('false'), false);
  assert.equal(isDemoModeEnabled(undefined), false);
  assert.equal(isDemoModeEnabled('1'), false);
  assert.equal(isDemoModeEnabled('TRUE'), false);
});

test('App renders DemoBanner only when demo mode is enabled', () => {
  const appSource = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8');
  assert.match(appSource, /DEMO_MODE_ENABLED\s*&&\s*<DemoBanner\s*\/>/);
});

test('Login renders quick-login only when demo mode is enabled', () => {
  const loginSource = readFileSync(new URL('../pages/auth/Login.jsx', import.meta.url), 'utf8');
  assert.match(loginSource, /DEMO_MODE_ENABLED\s*&&/);
  // Quick-login credentials stay available for demo builds.
  assert.match(loginSource, /khachhang@nomnom\.local/);
  assert.match(loginSource, /admin@nomnom\.local/);
});
