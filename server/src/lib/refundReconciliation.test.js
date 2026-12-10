import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isReconcileEscalated,
  MAX_REFUND_RECONCILE_ATTEMPTS,
  nextReconcileAt,
  reconcileDelayMs,
  REFUND_RECONCILE_GRACE_MS,
  resolveRefundGatewayConfig,
  validateManualResolution,
} from './refundReconciliation.js';

test('reconciliation backoff doubles from the grace window and caps at one hour', () => {
  assert.equal(REFUND_RECONCILE_GRACE_MS, 2 * 60 * 1000);
  assert.equal(reconcileDelayMs(1), 2 * 60 * 1000);
  assert.equal(reconcileDelayMs(2), 4 * 60 * 1000);
  assert.equal(reconcileDelayMs(3), 8 * 60 * 1000);
  assert.equal(reconcileDelayMs(5), 32 * 60 * 1000);
  assert.equal(reconcileDelayMs(6), 60 * 60 * 1000);
  assert.equal(reconcileDelayMs(20), 60 * 60 * 1000);
});

test('nextReconcileAt schedules bounded retries then escalates to manual handling', () => {
  const from = new Date('2026-08-03T12:00:00.000Z');
  assert.equal(nextReconcileAt(1, from).getTime(), from.getTime() + 2 * 60 * 1000);
  assert.equal(isReconcileEscalated(1), false);
  assert.equal(isReconcileEscalated(MAX_REFUND_RECONCILE_ATTEMPTS - 1), false);
  assert.equal(isReconcileEscalated(MAX_REFUND_RECONCILE_ATTEMPTS), true);
  assert.equal(nextReconcileAt(MAX_REFUND_RECONCILE_ATTEMPTS, from), null);
  assert.ok(MAX_REFUND_RECONCILE_ATTEMPTS >= 5);
});

test('manual resolution requires a valid outcome, a long reason, and a gateway reference on success', () => {
  assert.equal(validateManualResolution({ resolution: 'maybe', reason: 'a long enough reason' }).ok, false);
  assert.equal(validateManualResolution({ resolution: 'failed', reason: 'short' }).ok, false);
  assert.equal(validateManualResolution({ resolution: 'failed' }).ok, false);
  assert.equal(validateManualResolution({ resolution: 'succeeded', reason: 'a long enough reason' }).ok, false);

  const failed = validateManualResolution({
    resolution: 'failed',
    reason: '  Gateway confirmed no refund was processed  ',
  });
  assert.equal(failed.ok, true);
  assert.equal(failed.value.reason, 'Gateway confirmed no refund was processed');
  assert.equal(failed.value.gatewayTxnId, null);

  const succeeded = validateManualResolution({
    resolution: 'succeeded',
    reason: 'Gateway portal shows refund completed',
    gatewayTxnId: ' 14000077 ',
  });
  assert.equal(succeeded.ok, true);
  assert.equal(succeeded.value.gatewayTxnId, '14000077');
});

test('gateway config resolution reports missing VNPay settings', () => {
  const missing = resolveRefundGatewayConfig({});
  assert.equal(missing.ready, false);
  assert.deepEqual(missing.missing.sort(), ['apiUrl', 'secret', 'tmnCode']);

  const ready = resolveRefundGatewayConfig({
    VNPAY_TMN_CODE: 'TMN1',
    VNPAY_HASH_SECRET: 'secret',
    VNPAY_API_URL: 'https://gateway.invalid/transaction',
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.config.tmnCode, 'TMN1');
});
