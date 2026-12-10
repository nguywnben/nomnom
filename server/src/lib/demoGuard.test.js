import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isProtectedDemoEmail,
  isProtectedDemoUserId,
  isProtectedDemoRestaurantId,
  isDemoModeEnabled,
  assertDemoModeAllowedInProduction,
  assertNotProtectedDemoUser,
  assertNotProtectedDemoRestaurant,
} from './demoGuard.js';

const DEMO_ON = { DEMO_MODE: 'true' };
const DEMO_OFF = { DEMO_MODE: 'false' };

test('isProtectedDemoEmail identifies demo emails correctly', () => {
  assert.equal(isProtectedDemoEmail('admin@nomnom.local'), true);
  assert.equal(isProtectedDemoEmail('KHachHang@nomnom.local '), true);
  assert.equal(isProtectedDemoEmail('nhahang@nomnom.local'), true);
  assert.equal(isProtectedDemoEmail('someone.else@example.com'), false);
  assert.equal(isProtectedDemoEmail(null), false);
});

test('isProtectedDemoUserId identifies seed demo accounts', () => {
  assert.equal(isProtectedDemoUserId(1), true);
  assert.equal(isProtectedDemoUserId('2'), true);
  assert.equal(isProtectedDemoUserId(7), true);
  assert.equal(isProtectedDemoUserId(999), false);
  assert.equal(isProtectedDemoUserId(null), false);
});

test('isProtectedDemoRestaurantId identifies seed demo restaurants', () => {
  assert.equal(isProtectedDemoRestaurantId(1), true);
  assert.equal(isProtectedDemoRestaurantId('2'), true);
  assert.equal(isProtectedDemoRestaurantId(3), true);
  assert.equal(isProtectedDemoRestaurantId(150), false);
  assert.equal(isProtectedDemoRestaurantId(null), false);
});

test('isDemoModeEnabled is true only for the exact string "true"', () => {
  assert.equal(isDemoModeEnabled(DEMO_ON), true);
  assert.equal(isDemoModeEnabled(DEMO_OFF), false);
  assert.equal(isDemoModeEnabled({}), false);
  assert.equal(isDemoModeEnabled({ DEMO_MODE: '1' }), false);
  assert.equal(isDemoModeEnabled({ DEMO_MODE: 'TRUE' }), false);
  assert.equal(isDemoModeEnabled({ DEMO_MODE: true }), false);
});

test('assertNotProtectedDemoUser throws 403 for demo accounts when demo mode is on', () => {
  assert.throws(
    () => assertNotProtectedDemoUser({ userId: 1 }, DEMO_ON),
    (err) => err.status === 403 && err.code === 'DEMO_ACCOUNT_PROTECTED',
  );

  assert.throws(
    () => assertNotProtectedDemoUser({ email: 'admin@nomnom.local' }, DEMO_ON),
    (err) => err.status === 403 && err.code === 'DEMO_ACCOUNT_PROTECTED',
  );

  // Normal user should not throw
  assert.doesNotThrow(() => assertNotProtectedDemoUser({ userId: 100, email: 'custom@example.com' }, DEMO_ON));
});

test('assertNotProtectedDemoUser blocks nobody when demo mode is off or unset', () => {
  for (const env of [DEMO_OFF, {}]) {
    assert.doesNotThrow(() => assertNotProtectedDemoUser({ userId: 1 }, env));
    assert.doesNotThrow(() => assertNotProtectedDemoUser({ userId: 2 }, env));
    assert.doesNotThrow(() => assertNotProtectedDemoUser({ userId: 7 }, env));
    assert.doesNotThrow(() => assertNotProtectedDemoUser({ email: 'admin@nomnom.local' }, env));
    assert.doesNotThrow(() => assertNotProtectedDemoUser({ email: 'khachhang@nomnom.local' }, env));
  }
});

test('assertNotProtectedDemoRestaurant throws 403 for demo restaurants when demo mode is on', () => {
  assert.throws(
    () => assertNotProtectedDemoRestaurant(1, DEMO_ON),
    (err) => err.status === 403 && err.code === 'DEMO_RESTAURANT_PROTECTED',
  );

  assert.doesNotThrow(() => assertNotProtectedDemoRestaurant(99, DEMO_ON));
});

test('assertNotProtectedDemoRestaurant blocks nobody when demo mode is off or unset', () => {
  for (const env of [DEMO_OFF, {}]) {
    assert.doesNotThrow(() => assertNotProtectedDemoRestaurant(1, env));
    assert.doesNotThrow(() => assertNotProtectedDemoRestaurant(2, env));
    assert.doesNotThrow(() => assertNotProtectedDemoRestaurant(3, env));
  }
});

test('assertDemoModeAllowedInProduction refuses demo mode in production without ALLOW_PROD_DEMO', () => {
  assert.throws(
    () => assertDemoModeAllowedInProduction({ NODE_ENV: 'production', DEMO_MODE: 'true' }),
    (err) => err.code === 'DEMO_MODE_NOT_ALLOWED_IN_PRODUCTION',
  );

  assert.throws(
    () => assertDemoModeAllowedInProduction({ NODE_ENV: 'production', DEMO_MODE: 'true', ALLOW_PROD_DEMO: 'false' }),
    (err) => err.code === 'DEMO_MODE_NOT_ALLOWED_IN_PRODUCTION',
  );
});

test('assertDemoModeAllowedInProduction normalizes NODE_ENV spelling', () => {
  for (const NODE_ENV of ['Production', 'production ', ' Production ', 'prod', 'PROD']) {
    assert.throws(
      () => assertDemoModeAllowedInProduction({ NODE_ENV, DEMO_MODE: 'true' }),
      (err) => err.code === 'DEMO_MODE_NOT_ALLOWED_IN_PRODUCTION',
    );
  }

  assert.doesNotThrow(() =>
    assertDemoModeAllowedInProduction({ NODE_ENV: 'Production', DEMO_MODE: 'true', ALLOW_PROD_DEMO: 'true' }),
  );
});

test('assertDemoModeAllowedInProduction allows explicit opt-in, non-production, and demo-off', () => {
  assert.doesNotThrow(() =>
    assertDemoModeAllowedInProduction({ NODE_ENV: 'production', DEMO_MODE: 'true', ALLOW_PROD_DEMO: 'true' }),
  );
  assert.doesNotThrow(() => assertDemoModeAllowedInProduction({ NODE_ENV: 'development', DEMO_MODE: 'true' }));
  assert.doesNotThrow(() => assertDemoModeAllowedInProduction({ NODE_ENV: 'production', DEMO_MODE: 'false' }));
  assert.doesNotThrow(() => assertDemoModeAllowedInProduction({ NODE_ENV: 'production' }));
  assert.doesNotThrow(() => assertDemoModeAllowedInProduction({}));
});
