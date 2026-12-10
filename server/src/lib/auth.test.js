import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertJwtSecretStrong,
  isProductionEnv,
  isUserActive,
  refreshMaxAgeSeconds,
} from './auth.js';

const STRONG = 'a'.repeat(48);

test('isProductionEnv normalizes NODE_ENV like the demo guard', () => {
  assert.equal(isProductionEnv({ NODE_ENV: 'production' }), true);
  assert.equal(isProductionEnv({ NODE_ENV: ' Prod ' }), true);
  assert.equal(isProductionEnv({ NODE_ENV: 'test' }), false);
  assert.equal(isProductionEnv({}), false);
});

test('assertJwtSecretStrong rejects weak secrets in production', () => {
  for (const env of [
    { NODE_ENV: 'production' },
    { NODE_ENV: 'production', JWT_SECRET: '' },
    { NODE_ENV: 'production', JWT_SECRET: 'dev-nomnom-change-me' },
    { NODE_ENV: 'production', JWT_SECRET: 'change-me-in-production' },
    { NODE_ENV: 'production', JWT_SECRET: 'too-short-secret' },
    { NODE_ENV: 'prod', JWT_SECRET: 'x'.repeat(31) },
  ]) {
    assert.throws(
      () => assertJwtSecretStrong(env),
      (err) => err.code === 'JWT_SECRET_WEAK',
      `expected rejection for ${JSON.stringify(env)}`,
    );
  }
});

test('assertJwtSecretStrong accepts a long secret in production', () => {
  assert.doesNotThrow(() => assertJwtSecretStrong({ NODE_ENV: 'production', JWT_SECRET: STRONG }));
  assert.doesNotThrow(() => assertJwtSecretStrong({ NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(32) }));
});

test('assertJwtSecretStrong allows weak dev secrets outside production', () => {
  assert.doesNotThrow(() => assertJwtSecretStrong({ NODE_ENV: 'test' }));
  assert.doesNotThrow(() => assertJwtSecretStrong({}));
  assert.doesNotThrow(() => assertJwtSecretStrong({ NODE_ENV: 'development', JWT_SECRET: 'dev' }));
});

test('isUserActive treats only active (or expired-suspension) users as active', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  assert.equal(isUserActive({ status: 'active' }, now), true);
  assert.equal(isUserActive({ status: 'suspended', suspension_expires_at: null }, now), false);
  assert.equal(isUserActive({ status: 'suspended', suspension_expires_at: '2026-12-11T00:00:00Z' }, now), false);
  assert.equal(isUserActive({ status: 'suspended', suspension_expires_at: '2026-12-09T00:00:00Z' }, now), true);
  assert.equal(isUserActive({ status: 'pending' }, now), false);
  assert.equal(isUserActive({ status: 'banned' }, now), false);
  assert.equal(isUserActive(null, now), false);
});

test('refreshMaxAgeSeconds preserves remember-me TTL', () => {
  assert.equal(refreshMaxAgeSeconds(true), 30 * 86400);
  assert.equal(refreshMaxAgeSeconds(false), 1 * 86400);
});
