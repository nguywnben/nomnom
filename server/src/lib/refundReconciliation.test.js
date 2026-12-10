import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isQueryDrResponseConsistent,
  isReconcileEscalated,
  MIN_MANUAL_RECONCILE_INTERVAL_MS,
  MAX_REFUND_RECONCILE_ATTEMPTS,
  nextReconcileAt,
  reconcileDueRefunds,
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

test('QueryDR consistency requires command, merchant, txn ref, and amount to match', () => {
  const base = {
    vnp_Command: 'querydr',
    vnp_TransactionType: '02',
    vnp_TmnCode: 'TMN1',
    vnp_TxnRef: 'ORDER-1',
    vnp_Amount: '11500000',
    vnp_TransactionNo: '14000088',
  };
  const expected = { txnRef: 'ORDER-1', amount: 115000, tmnCode: 'TMN1' };

  assert.equal(isQueryDrResponseConsistent(base, expected), true);
  assert.equal(isQueryDrResponseConsistent({ ...base, vnp_Command: 'refund' }, expected), false);
  assert.equal(isQueryDrResponseConsistent({ ...base, vnp_TransactionType: '01' }, expected), false);
  const { vnp_TransactionType: _type, ...withoutType } = base;
  assert.equal(isQueryDrResponseConsistent(withoutType, expected), false);
  assert.equal(isQueryDrResponseConsistent({ ...base, vnp_TmnCode: 'OTHER' }, expected), false);
  const { vnp_TmnCode: _tmn, ...withoutTmn } = base;
  assert.equal(isQueryDrResponseConsistent(withoutTmn, expected), false);
  assert.equal(isQueryDrResponseConsistent({ ...base, vnp_TxnRef: 'OTHER-TXN' }, expected), false);
  assert.equal(isQueryDrResponseConsistent({ ...base, vnp_Amount: '999' }, expected), false);
  assert.equal(isQueryDrResponseConsistent({ ...base, vnp_TransactionNo: '' }, { ...expected, requireTransactionNo: true }), false);
  assert.equal(isQueryDrResponseConsistent({ ...base, vnp_TransactionNo: '' }, expected), true);
  assert.equal(MIN_MANUAL_RECONCILE_INTERVAL_MS, 15 * 1000);
});

test('due-refund sweep stops starting new attempts when shouldStop flips', async () => {
  const pool = {
    query: async (sql) => {
      if (sql.includes('SELECT id FROM payment_refunds')) return [[{ id: 1 }, { id: 2 }, { id: 3 }]];
      // Snapshot lookup inside reconcileInitiatedRefund finds nothing.
      return [[]];
    },
  };
  let checks = 0;
  const summary = await reconcileDueRefunds({
    pool,
    config: { tmnCode: 'TMN1' },
    shouldStop: () => {
      checks += 1;
      return checks > 2;
    },
  });

  assert.equal(summary.checked, 2);
  assert.equal(summary.stoppedEarly, true);
  assert.equal(summary.truncated, true);
});
