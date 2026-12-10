import assert from 'node:assert/strict';
import test from 'node:test';

import {
  normalizeRefundBatchSize,
  normalizeRefundDeadlineMs,
  normalizeShutdownTimeoutMs,
  normalizeWorkerIntervalMs,
  resolveInlineWorkerEnabled,
} from './workerConfig.js';

test('inline worker defaults off in production and on elsewhere', () => {
  assert.equal(resolveInlineWorkerEnabled({}), true);
  assert.equal(resolveInlineWorkerEnabled({ NODE_ENV: 'development' }), true);
  assert.equal(resolveInlineWorkerEnabled({ NODE_ENV: 'test' }), true);
  assert.equal(resolveInlineWorkerEnabled({ NODE_ENV: 'production' }), false);
  assert.equal(resolveInlineWorkerEnabled({ NODE_ENV: 'prod' }), false);
  assert.equal(resolveInlineWorkerEnabled({ NODE_ENV: ' Production ' }), false);
});

test('explicit ENABLE_INLINE_WORKER always wins over the environment default', () => {
  assert.equal(resolveInlineWorkerEnabled({ NODE_ENV: 'production', ENABLE_INLINE_WORKER: 'true' }), true);
  assert.equal(resolveInlineWorkerEnabled({ NODE_ENV: 'production', ENABLE_INLINE_WORKER: 'false' }), false);
  assert.equal(resolveInlineWorkerEnabled({ NODE_ENV: 'development', ENABLE_INLINE_WORKER: 'false' }), false);
  assert.equal(resolveInlineWorkerEnabled({ NODE_ENV: 'development', ENABLE_INLINE_WORKER: ' TRUE ' }), true);
  // Unrecognized values fall back to the environment default.
  assert.equal(resolveInlineWorkerEnabled({ NODE_ENV: 'production', ENABLE_INLINE_WORKER: 'yes' }), false);
  assert.equal(resolveInlineWorkerEnabled({ NODE_ENV: 'development', ENABLE_INLINE_WORKER: '' }), true);
});

test('worker interval is clamped to a sane cadence', () => {
  assert.equal(normalizeWorkerIntervalMs(undefined), 60_000);
  assert.equal(normalizeWorkerIntervalMs('1500'), 1500);
  assert.equal(normalizeWorkerIntervalMs('10'), 250);
  assert.equal(normalizeWorkerIntervalMs('99999999'), 3_600_000);
  assert.equal(normalizeWorkerIntervalMs('abc'), 60_000);
  assert.equal(normalizeWorkerIntervalMs('1500.5'), 60_000);
});

test('refund batch and deadline stay within reconcile bounds', () => {
  assert.equal(normalizeRefundBatchSize(undefined), 20);
  assert.equal(normalizeRefundBatchSize('0'), 1);
  assert.equal(normalizeRefundBatchSize('500'), 100);
  assert.equal(normalizeRefundBatchSize('invalid'), 20);

  assert.equal(normalizeRefundDeadlineMs(undefined), 45_000);
  assert.equal(normalizeRefundDeadlineMs('0'), 0);
  assert.equal(normalizeRefundDeadlineMs('-5'), 0);
  assert.equal(normalizeRefundDeadlineMs('999999'), 300_000);
});

test('shutdown timeout is bounded', () => {
  assert.equal(normalizeShutdownTimeoutMs(undefined), 15_000);
  assert.equal(normalizeShutdownTimeoutMs('2000'), 2000);
  assert.equal(normalizeShutdownTimeoutMs('999999'), 120_000);
  assert.equal(normalizeShutdownTimeoutMs('nope'), 15_000);
  // Zero/negative budgets would time out every shutdown instantly.
  assert.equal(normalizeShutdownTimeoutMs('0'), 1_000);
  assert.equal(normalizeShutdownTimeoutMs('-5'), 1_000);
  assert.equal(normalizeShutdownTimeoutMs('500'), 1_000);
});
