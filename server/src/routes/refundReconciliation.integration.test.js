import 'dotenv/config';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-refund-reconciliation-tests';
process.env.VNPAY_TMN_CODE = process.env.VNPAY_TMN_CODE || 'TESTTMN01';
process.env.VNPAY_HASH_SECRET = process.env.VNPAY_HASH_SECRET || 'test-hash-secret-for-vnpay';
process.env.VNPAY_API_URL = process.env.VNPAY_API_URL || 'https://gateway.invalid/transaction';

const { default: pool } = await import('../db/pool.js');
const { signAccessToken } = await import('../lib/auth.js');
const { QUERYDR_RESPONSE_FIELDS, REFUND_RESPONSE_FIELDS, signPipeFields } = await import('../lib/vnpay.js');
const { default: adminRoutes } = await import('./admin.routes.js');
const { reconcileDueRefunds } = await import('../lib/refundReconciliation.js');

const SECRET = process.env.VNPAY_HASH_SECRET;

let server;
let baseUrl;
let seedCounter = 0;
// Refunds seeded by this file stay 'initiated' by design in several tests.
// Terminalize them in after() so a second suite run on the same database
// (verify-release --rounds 2) does not fill the reconciliation sweep batch
// (20) with stale rows ahead of the sweep test's own seed.
const seededRefundIds = [];

function tokenFor(user, roles) {
  return signAccessToken({ id: user.id, primary_role: user.primary_role }, roles);
}

async function seedUser({ role, prefix }) {
  seedCounter += 1;
  const suffix = `${Date.now()}${seedCounter}`;
  const [result] = await pool.query(
    `INSERT INTO users (email, password_hash, full_name, primary_role, status)
     VALUES (?, 'hash', ?, ?, 'active')`,
    [`${prefix}-${suffix}@example.com`, prefix, role],
  );
  await pool.query('INSERT INTO user_roles (user_id, role) VALUES (?, ?)', [result.insertId, role]);
  return { id: result.insertId, primary_role: role };
}

async function seedInitiatedRefund(prefix, { createRefund = true } = {}) {
  const admin = await seedUser({ role: 'admin', prefix: `${prefix}-admin` });
  const customer = await seedUser({ role: 'customer', prefix: `${prefix}-customer` });
  const merchant = await seedUser({ role: 'merchant', prefix: `${prefix}-merchant` });
  seedCounter += 1;
  const suffix = `${Date.now()}${seedCounter}`;

  const [restaurant] = await pool.query(
    `INSERT INTO restaurants (owner_user_id, name, slug, phone, city, district, address_line, status)
     VALUES (?, 'Quán đối soát hoàn tiền', ?, '0901000999', 'Hồ Chí Minh', 'Q.1', '1 Đường Kiểm thử', 'active')`,
    [merchant.id, `recon-${suffix}`],
  );
  const restaurantId = restaurant.insertId;
  const totalAmount = 115000;
  const [order] = await pool.query(
    `INSERT INTO orders (
       order_code, customer_id, restaurant_id, delivery_address_snapshot,
       delivery_lat, delivery_lng, pickup_lat, pickup_lng,
       subtotal, delivery_fee, discount_amount, total_amount, merchant_earning,
       status, payment_method, payment_status
     ) VALUES (?, ?, ?, '1 Đường Kiểm thử', 10.779, 106.699, 10.779, 106.699,
       ?, 0, 0, ?, 0, 'placed', 'vnpay', 'paid')`,
    [`QDR${suffix}`.slice(0, 20), customer.id, restaurantId, totalAmount, totalAmount],
  );
  const orderId = order.insertId;
  const gatewayReference = `NN${suffix}`.slice(0, 20);
  const [payment] = await pool.query(
    `INSERT INTO payments (order_id, method, amount, currency, gateway, gateway_reference, gateway_txn_id, status, paid_at, gateway_created_at)
     VALUES (?, 'vnpay', ?, 'VND', 'vnpay', ?, '14123456', 'succeeded', NOW(), NOW())`,
    [orderId, totalAmount, gatewayReference],
  );

  const [voucher] = await pool.query(
    `INSERT INTO vouchers (restaurant_id, created_by_user_id, code, name, discount_type, discount_value, starts_at, ends_at, status)
     VALUES (?, ?, ?, 'Giảm đối soát', 'fixed', 10000, NOW() - INTERVAL 1 DAY, NOW() + INTERVAL 7 DAY, 'active')`,
    [restaurantId, merchant.id, `QDRV${suffix}`.slice(0, 40)],
  );
  await pool.query(
    `INSERT INTO voucher_redemptions (voucher_id, customer_id, order_id, discount_amount, status, redeemed_at)
     VALUES (?, ?, ?, 10000, 'redeemed', NOW())`,
    [voucher.insertId, customer.id, orderId],
  );

  const requestId = `RF-QDR-${suffix}`.slice(0, 120);
  let refundId = null;
  if (createRefund) {
    const [refund] = await pool.query(
      `INSERT INTO payment_refunds (payment_id, order_id, request_id, amount, status)
       VALUES (?, ?, ?, ?, 'initiated')`,
      [payment.insertId, orderId, requestId, totalAmount],
    );
    refundId = refund.insertId;
    seededRefundIds.push(refundId);
  }
  return {
    admin, customer, merchant, orderId, gatewayReference, totalAmount,
    refundId, requestId,
    gatewayTxnNo: `14${suffix}`,
  };
}

function queryDrResponse(seed, overrides = {}, { sign = true } = {}) {
  const response = {
    vnp_ResponseId: 'test-querydr-response',
    vnp_Command: 'querydr',
    vnp_ResponseCode: '00',
    vnp_Message: 'Success',
    vnp_TmnCode: process.env.VNPAY_TMN_CODE,
    vnp_TxnRef: seed.gatewayReference,
    vnp_Amount: String(seed.totalAmount * 100),
    vnp_BankCode: 'NCB',
    vnp_PayDate: '20260803194000',
    vnp_TransactionNo: seed.gatewayTxnNo,
    vnp_TransactionType: '02',
    vnp_TransactionStatus: '00',
    vnp_OrderInfo: `Truy van ${seed.gatewayReference}`,
    ...overrides,
  };
  response.vnp_SecureHash = sign ? signPipeFields(response, QUERYDR_RESPONSE_FIELDS, SECRET) : '0'.repeat(128);
  return response;
}

async function reconcileWithStubbedGateway(seed, buildResponse) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('gateway.invalid')) return originalFetch(url, options);
    const requestBody = JSON.parse(options.body);
    calls.push(requestBody);
    return { ok: true, text: async () => JSON.stringify(buildResponse(requestBody)) };
  };
  try {
    const response = await fetch(`${baseUrl}/api/v1/admin/refunds/${seed.refundId}/reconcile`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenFor(seed.admin, ['admin'])}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    return { status: response.status, body: await response.json().catch(() => ({})), calls };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function adminPost(seed, refundId, action, payload) {
  const response = await fetch(`${baseUrl}/api/v1/admin/refunds/${refundId}/${action}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenFor(seed.admin, ['admin'])}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/admin', adminRoutes);
  app.use((err, _req, res, _next) => {
    const status = err.status ?? 500;
    if (status === 500) console.error('[refund-recon-test]', err);
    res.status(status).json({ error: status === 500 ? 'Internal error' : err.message });
  });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (seededRefundIds.length > 0) {
    await pool.query(
      "UPDATE payment_refunds SET status = 'failed' WHERE status = 'initiated' AND id IN (?)",
      [seededRefundIds],
    );
  }
  await pool.end();
});

test('admin refund list filters by status and rejects invalid status and non-admins', async () => {
  const seed = await seedInitiatedRefund('list');

  const ok = await fetch(`${baseUrl}/api/v1/admin/refunds?status=initiated&limit=100`, {
    headers: { Authorization: `Bearer ${tokenFor(seed.admin, ['admin'])}` },
  });
  assert.equal(ok.status, 200);
  const okBody = await ok.json();
  const item = okBody.items.find((row) => row.id === seed.refundId);
  assert.ok(item, 'seeded initiated refund is listed');
  assert.equal(item.status, 'initiated');
  assert.equal(item.orderId, seed.orderId);
  assert.equal(Number(item.amount), seed.totalAmount);
  assert.equal(item.reconcileAttempts, 0);

  const bad = await fetch(`${baseUrl}/api/v1/admin/refunds?status=bogus`, {
    headers: { Authorization: `Bearer ${tokenFor(seed.admin, ['admin'])}` },
  });
  assert.equal(bad.status, 400);

  const forbidden = await fetch(`${baseUrl}/api/v1/admin/refunds?status=initiated`, {
    headers: { Authorization: `Bearer ${tokenFor(seed.customer, ['customer'])}` },
  });
  assert.equal(forbidden.status, 403);
});

test('QueryDR succeeded finalizes the refund and cancels the order exactly once', async () => {
  const seed = await seedInitiatedRefund('qsuccess');

  const first = await reconcileWithStubbedGateway(seed, () => queryDrResponse(seed));
  assert.equal(first.status, 200);
  assert.equal(first.body.refund.status, 'succeeded');
  assert.equal(first.calls.length, 1);
  assert.equal(first.calls[0].vnp_Command, 'querydr');
  assert.equal(first.calls[0].vnp_TxnRef, seed.gatewayReference);
  assert.match(first.calls[0].vnp_SecureHash, /^[a-f0-9]{128}$/);

  const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'cancelled');
  assert.equal(order.payment_status, 'refunded');

  const [[voucher]] = await pool.query('SELECT status FROM voucher_redemptions WHERE order_id = ?', [seed.orderId]);
  assert.equal(voucher.status, 'released');

  const [[refund]] = await pool.query('SELECT * FROM payment_refunds WHERE id = ?', [seed.refundId]);
  assert.equal(refund.status, 'succeeded');
  assert.equal(refund.gateway_txn_id, seed.gatewayTxnNo);
  assert.equal(Number(refund.reconcile_attempts), 1);

  // Idempotent: a second reconcile must not call the gateway or repeat side effects.
  const second = await reconcileWithStubbedGateway(seed, () => queryDrResponse(seed));
  assert.equal(second.status, 200);
  assert.equal(second.body.outcome, 'already_terminal');
  assert.equal(second.calls.length, 0);

  const [cancels] = await pool.query(
    "SELECT id FROM audit_logs WHERE action = 'huy_don_hang' AND target_type = 'order' AND target_id = ?",
    [String(seed.orderId)],
  );
  assert.equal(cancels.length, 1);
});

test('QueryDR terminal failure marks the refund failed and leaves the order untouched', async () => {
  const seed = await seedInitiatedRefund('qfailed');

  const result = await reconcileWithStubbedGateway(seed, () => queryDrResponse(seed, {
    vnp_TransactionStatus: '02',
    vnp_TransactionNo: '',
    vnp_Message: 'Refund failed at gateway',
  }));
  assert.equal(result.status, 200);
  assert.equal(result.body.refund.status, 'failed');

  const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'placed');
  assert.equal(order.payment_status, 'paid');

  const [[refund]] = await pool.query('SELECT status, completed_at FROM payment_refunds WHERE id = ?', [seed.refundId]);
  assert.equal(refund.status, 'failed');
  assert.ok(refund.completed_at);
});

test('QueryDR still-pending keeps the refund initiated with backoff scheduled', async () => {
  const seed = await seedInitiatedRefund('qpending');

  const result = await reconcileWithStubbedGateway(seed, () => queryDrResponse(seed, {
    vnp_TransactionStatus: '01',
    vnp_TransactionNo: '',
  }));
  assert.equal(result.status, 202);
  assert.equal(result.body.code, 'REFUND_RECONCILIATION_REQUIRED');
  assert.equal(result.body.refund.status, 'initiated');

  const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'placed');
  assert.equal(order.payment_status, 'paid');

  const [[refund]] = await pool.query(
    'SELECT status, reconcile_attempts, last_reconciled_at, next_reconcile_at FROM payment_refunds WHERE id = ?',
    [seed.refundId],
  );
  assert.equal(refund.status, 'initiated');
  assert.equal(Number(refund.reconcile_attempts), 1);
  // Backoff is scheduled about 2 minutes after the attempt (compared
  // relative to last_reconciled_at so DB/node timezone settings cannot
  // skew the assertion).
  const delayMs = new Date(refund.next_reconcile_at) - new Date(refund.last_reconciled_at);
  assert.ok(delayMs >= 60 * 1000 && delayMs <= 5 * 60 * 1000, `unexpected reconcile delay ${delayMs}ms`);
});

test('QueryDR unsigned response and amount mismatch both stay initiated without cancelling', async () => {
  const unsignedSeed = await seedInitiatedRefund('qunsigned');
  const unsigned = await reconcileWithStubbedGateway(
    unsignedSeed,
    () => queryDrResponse(unsignedSeed, {}, { sign: false }),
  );
  assert.equal(unsigned.status, 202);
  const [[unsignedOrder]] = await pool.query('SELECT status FROM orders WHERE id = ?', [unsignedSeed.orderId]);
  assert.equal(unsignedOrder.status, 'placed');

  const mismatchSeed = await seedInitiatedRefund('qamount');
  const mismatch = await reconcileWithStubbedGateway(
    mismatchSeed,
    () => queryDrResponse(mismatchSeed, { vnp_Amount: String(mismatchSeed.totalAmount * 100 + 100) }),
  );
  assert.equal(mismatch.status, 202);
  const [[mismatchRefund]] = await pool.query('SELECT status FROM payment_refunds WHERE id = ?', [mismatchSeed.refundId]);
  assert.equal(mismatchRefund.status, 'initiated');
  const [[mismatchOrder]] = await pool.query('SELECT status FROM orders WHERE id = ?', [mismatchSeed.orderId]);
  assert.equal(mismatchOrder.status, 'placed');
});

test('manual resolve validates reason length and gateway reference before applying', async () => {
  const seed = await seedInitiatedRefund('resolvevalid');

  const shortReason = await adminPost(seed, seed.refundId, 'resolve', {
    resolution: 'succeeded', reason: 'short', gatewayTxnId: '14000001',
  });
  assert.equal(shortReason.status, 400);

  const missingRef = await adminPost(seed, seed.refundId, 'resolve', {
    resolution: 'succeeded', reason: 'Gateway portal confirms completion',
  });
  assert.equal(missingRef.status, 400);

  const badOutcome = await adminPost(seed, seed.refundId, 'resolve', {
    resolution: 'unknown', reason: 'Gateway portal confirms completion',
  });
  assert.equal(badOutcome.status, 400);

  const [[refund]] = await pool.query('SELECT status FROM payment_refunds WHERE id = ?', [seed.refundId]);
  assert.equal(refund.status, 'initiated');
});

test('manual resolve succeeded cancels the order once, audits the reason, and rejects repeats', async () => {
  const seed = await seedInitiatedRefund('resolveok');
  const reason = 'VNPay portal shows refund completed on 2026-08-03';

  const result = await adminPost(seed, seed.refundId, 'resolve', {
    resolution: 'succeeded', reason, gatewayTxnId: seed.gatewayTxnNo,
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.refund.status, 'succeeded');

  const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'cancelled');
  assert.equal(order.payment_status, 'refunded');

  const [[refund]] = await pool.query('SELECT * FROM payment_refunds WHERE id = ?', [seed.refundId]);
  assert.equal(refund.status, 'succeeded');
  assert.equal(refund.gateway_txn_id, seed.gatewayTxnNo);
  assert.equal(Number(refund.reconciled_by_admin_id), seed.admin.id);
  assert.equal(refund.reconcile_note, reason);

  const [audits] = await pool.query(
    "SELECT metadata FROM audit_logs WHERE target_type = 'payment_refund' AND target_id = ? ORDER BY id DESC LIMIT 1",
    [String(seed.refundId)],
  );
  assert.ok(audits.length >= 1, 'manual resolve writes a payment_refund audit entry');
  const metadata = typeof audits[0].metadata === 'string' ? JSON.parse(audits[0].metadata) : audits[0].metadata;
  assert.equal(metadata.lyDo, reason);
  assert.equal(metadata.maGiaoDichHoanTien, seed.gatewayTxnNo);

  const repeat = await adminPost(seed, seed.refundId, 'resolve', {
    resolution: 'succeeded', reason, gatewayTxnId: seed.gatewayTxnNo,
  });
  assert.equal(repeat.status, 409);
});

test('manual resolve failed leaves the order untouched and blocks later reconciliation', async () => {
  const seed = await seedInitiatedRefund('resolvefail');

  const result = await adminPost(seed, seed.refundId, 'resolve', {
    resolution: 'failed', reason: 'Gateway confirms refund was never processed',
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.refund.status, 'failed');

  const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'placed');
  assert.equal(order.payment_status, 'paid');

  const after = await reconcileWithStubbedGateway(seed, () => queryDrResponse(seed));
  assert.equal(after.status, 200);
  assert.equal(after.body.outcome, 'already_terminal');
  assert.equal(after.calls.length, 0);

  const missing = await adminPost(seed, 999999999, 'resolve', {
    resolution: 'failed', reason: 'Gateway confirms refund was never processed',
  });
  assert.equal(missing.status, 404);
});

test('mismatched signed failure responses stay initiated instead of terminalizing as failed', async () => {
  const amountSeed = await seedInitiatedRefund('mismatchfailamt');
  const amountResult = await reconcileWithStubbedGateway(amountSeed, () => queryDrResponse(amountSeed, {
    vnp_TransactionStatus: '02',
    vnp_TransactionNo: '',
    vnp_Amount: String(amountSeed.totalAmount * 100 + 500),
  }));
  assert.equal(amountResult.status, 202);
  assert.equal(amountResult.body.refund.status, 'initiated');
  const [[amountRefund]] = await pool.query('SELECT status FROM payment_refunds WHERE id = ?', [amountSeed.refundId]);
  assert.equal(amountRefund.status, 'initiated');
  const [[amountOrder]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [amountSeed.orderId]);
  assert.equal(amountOrder.status, 'placed');
  assert.equal(amountOrder.payment_status, 'paid');

  const txnSeed = await seedInitiatedRefund('mismatchfailtxn');
  const txnResult = await reconcileWithStubbedGateway(txnSeed, () => queryDrResponse(txnSeed, {
    vnp_TxnRef: 'OTHER-TXN',
    vnp_TransactionStatus: '02',
    vnp_TransactionNo: '',
  }));
  assert.equal(txnResult.status, 202);
  const [[txnRefund]] = await pool.query('SELECT status FROM payment_refunds WHERE id = ?', [txnSeed.refundId]);
  assert.equal(txnRefund.status, 'initiated');
});

test('non-00 inquiry response codes and missing gateway txn number stay initiated', async () => {
  const codeSeed = await seedInitiatedRefund('inquiryerr');
  const codeResult = await reconcileWithStubbedGateway(codeSeed, () => queryDrResponse(codeSeed, {
    vnp_ResponseCode: '99',
    vnp_TransactionStatus: '00',
  }));
  assert.equal(codeResult.status, 202);
  const [[codeRefund]] = await pool.query('SELECT status FROM payment_refunds WHERE id = ?', [codeSeed.refundId]);
  assert.equal(codeRefund.status, 'initiated');
  const [[codeOrder]] = await pool.query('SELECT status FROM orders WHERE id = ?', [codeSeed.orderId]);
  assert.equal(codeOrder.status, 'placed');

  const noTxnSeed = await seedInitiatedRefund('notxn');
  const noTxnResult = await reconcileWithStubbedGateway(noTxnSeed, () => queryDrResponse(noTxnSeed, {
    vnp_TransactionNo: '',
  }));
  assert.equal(noTxnResult.status, 202);
  const [[noTxnRefund]] = await pool.query('SELECT status FROM payment_refunds WHERE id = ?', [noTxnSeed.refundId]);
  assert.equal(noTxnRefund.status, 'initiated');
});

test('manual reconcile is throttled right after an attempt and refused once escalated', async () => {
  const throttledSeed = await seedInitiatedRefund('throttle');
  await pool.query(
    'UPDATE payment_refunds SET reconcile_attempts = 1, last_reconciled_at = NOW() WHERE id = ?',
    [throttledSeed.refundId],
  );
  const throttled = await reconcileWithStubbedGateway(throttledSeed, () => queryDrResponse(throttledSeed));
  assert.equal(throttled.status, 429);
  assert.equal(throttled.body.code, 'REFUND_RECONCILE_THROTTLED');
  assert.equal(throttled.calls.length, 0);

  const escalatedSeed = await seedInitiatedRefund('escalated');
  await pool.query(
    'UPDATE payment_refunds SET reconcile_attempts = 10 WHERE id = ?',
    [escalatedSeed.refundId],
  );
  const escalated = await reconcileWithStubbedGateway(escalatedSeed, () => queryDrResponse(escalatedSeed));
  assert.equal(escalated.status, 409);
  assert.equal(escalated.body.code, 'REFUND_RECONCILIATION_ESCALATED');
  assert.equal(escalated.calls.length, 0);
});

test('manual resolve rejects a gateway transaction reference already used by a succeeded refund', async () => {
  const firstSeed = await seedInitiatedRefund('dupfirst');
  const first = await adminPost(firstSeed, firstSeed.refundId, 'resolve', {
    resolution: 'succeeded',
    reason: 'Gateway portal shows refund completed',
    gatewayTxnId: firstSeed.gatewayTxnNo,
  });
  assert.equal(first.status, 200);

  const secondSeed = await seedInitiatedRefund('dupsecond');
  const duplicate = await adminPost(secondSeed, secondSeed.refundId, 'resolve', {
    resolution: 'succeeded',
    reason: 'Gateway portal shows refund completed',
    gatewayTxnId: firstSeed.gatewayTxnNo,
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, 'REFUND_GATEWAY_TXN_DUPLICATE');

  const [[secondRefund]] = await pool.query('SELECT status, gateway_txn_id FROM payment_refunds WHERE id = ?', [secondSeed.refundId]);
  assert.equal(secondRefund.status, 'initiated');
  assert.equal(secondRefund.gateway_txn_id, null);
  const [[secondOrder]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [secondSeed.orderId]);
  assert.equal(secondOrder.status, 'placed');
  assert.equal(secondOrder.payment_status, 'paid');
});

test('background sweep finalizes with a system-actor audit trail (admin_id NULL)', async () => {
  const seed = await seedInitiatedRefund('sweep');
  await pool.query(
    'UPDATE payment_refunds SET next_reconcile_at = NOW() - INTERVAL 1 MINUTE WHERE id = ?',
    [seed.refundId],
  );

  const summary = await reconcileDueRefunds({
    fetchFn: async () => ({
      ok: true,
      text: async () => JSON.stringify(queryDrResponse(seed)),
    }),
  });
  assert.ok(summary.succeeded >= 1, `sweep summary ${JSON.stringify(summary)}`);

  const [[refund]] = await pool.query('SELECT status, gateway_txn_id FROM payment_refunds WHERE id = ?', [seed.refundId]);
  assert.equal(refund.status, 'succeeded');
  assert.equal(refund.gateway_txn_id, seed.gatewayTxnNo);

  const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'cancelled');
  assert.equal(order.payment_status, 'refunded');

  const [systemAudits] = await pool.query(
    "SELECT admin_id, metadata FROM audit_logs WHERE target_type = 'payment_refund' AND target_id = ? AND admin_id IS NULL AND action = 'doi_soat_hoan_tien_querydr'",
    [String(seed.refundId)],
  );
  assert.ok(systemAudits.length >= 1, 'system reconciliation writes an audit row');
  const metadata = typeof systemAudits[0].metadata === 'string'
    ? JSON.parse(systemAudits[0].metadata)
    : systemAudits[0].metadata;
  assert.equal(metadata.nguon, 'system');
});

test('QueryDR payment-type echo (type 01) does not finalize the refund or cancel the order', async () => {
  const seed = await seedInitiatedRefund('paytype');
  const result = await reconcileWithStubbedGateway(seed, () => queryDrResponse(seed, {
    vnp_TransactionType: '01',
  }));
  assert.equal(result.status, 202);
  assert.equal(result.body.refund.status, 'initiated');
  const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'placed');
  assert.equal(order.payment_status, 'paid');

  // The type gate applies to terminal failure too: a payment-type echo with
  // status 02 must not mark the refund failed (which would invite a retry
  // of a refund the gateway may already have completed).
  const failSeed = await seedInitiatedRefund('paytypefail');
  const failResult = await reconcileWithStubbedGateway(failSeed, () => queryDrResponse(failSeed, {
    vnp_TransactionType: '01',
    vnp_TransactionStatus: '02',
    vnp_TransactionNo: '',
  }));
  assert.equal(failResult.status, 202);
  assert.equal(failResult.body.refund.status, 'initiated');
  const [[failRefund]] = await pool.query('SELECT status FROM payment_refunds WHERE id = ?', [failSeed.refundId]);
  assert.equal(failRefund.status, 'initiated');
  const [[failOrder]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [failSeed.orderId]);
  assert.equal(failOrder.status, 'placed');
  assert.equal(failOrder.payment_status, 'paid');
});

test('manual reconcile respects the scheduled backoff time', async () => {
  const seed = await seedInitiatedRefund('nextthrottle');
  await pool.query(
    'UPDATE payment_refunds SET reconcile_attempts = 1, next_reconcile_at = NOW() + INTERVAL 5 MINUTE WHERE id = ?',
    [seed.refundId],
  );
  const result = await reconcileWithStubbedGateway(seed, () => queryDrResponse(seed));
  assert.equal(result.status, 429);
  assert.equal(result.body.code, 'REFUND_RECONCILE_THROTTLED');
  assert.ok(result.body.retryAfterSeconds >= 240, `retryAfter=${result.body.retryAfterSeconds}`);
  assert.equal(result.calls.length, 0);
});

test('simultaneous double reconcile finalizes exactly once', async () => {
  const seed = await seedInitiatedRefund('concurrent');
  const originalFetch = globalThis.fetch;
  const calls = [];
  let releaseGateway;
  const gatewayGate = new Promise((resolve) => { releaseGateway = resolve; });
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('gateway.invalid')) return originalFetch(url, options);
    calls.push(JSON.parse(options.body));
    await gatewayGate;
    return { ok: true, text: async () => JSON.stringify(queryDrResponse(seed)) };
  };
  try {
    const auth = { Authorization: `Bearer ${tokenFor(seed.admin, ['admin'])}` };
    const attempt = () => fetch(`${baseUrl}/api/v1/admin/refunds/${seed.refundId}/reconcile`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) }));

    const both = Promise.all([attempt(), attempt()]);
    // Wait until both requests have reached the gateway, then release them together.
    for (let i = 0; i < 100 && calls.length < 2; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(calls.length, 2);
    releaseGateway();
    const results = await both;

    assert.deepEqual(results.map((r) => r.status).sort(), [200, 200]);
    const outcomes = results.map((r) => r.body.outcome).sort();
    assert.deepEqual(outcomes, ['already_terminal', 'succeeded']);

    const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
    assert.equal(order.status, 'cancelled');
    assert.equal(order.payment_status, 'refunded');
    const [[refund]] = await pool.query('SELECT status FROM payment_refunds WHERE id = ?', [seed.refundId]);
    assert.equal(refund.status, 'succeeded');
    const [cancels] = await pool.query(
      "SELECT id FROM audit_logs WHERE action = 'huy_don_hang' AND target_type = 'order' AND target_id = ?",
      [String(seed.orderId)],
    );
    assert.equal(cancels.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('sweep respects its deadline budget', async () => {
  const seed = await seedInitiatedRefund('deadline');
  await pool.query(
    'UPDATE payment_refunds SET next_reconcile_at = NOW() - INTERVAL 1 MINUTE WHERE id = ?',
    [seed.refundId],
  );
  const summary = await reconcileDueRefunds({
    deadlineMs: 0,
    fetchFn: async () => { throw new Error('must not be called'); },
  });
  assert.equal(summary.truncated, true);
  assert.equal(summary.checked, 0);
  const [[refund]] = await pool.query('SELECT status FROM payment_refunds WHERE id = ?', [seed.refundId]);
  assert.equal(refund.status, 'initiated');
});

test('phase-2 initiation never overwrites a refund finalized while its gateway call was in flight', async () => {
  const seed = await seedInitiatedRefund('phase2race', { createRefund: false });
  const originalFetch = globalThis.fetch;
  let releaseGateway;
  let signalEntered;
  const entered = new Promise((resolve) => { signalEntered = resolve; });
  const gate = new Promise((resolve) => { releaseGateway = resolve; });
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('gateway.invalid')) return originalFetch(url, options);
    const requestBody = JSON.parse(options.body);
    signalEntered(requestBody);
    await gate;
    // Signed terminal FAILURE: without the phase-2 recheck this would
    // downgrade the manually-resolved succeeded refund to failed.
    const response = {
      vnp_ResponseId: 'test-refund-response',
      vnp_Command: 'refund',
      vnp_ResponseCode: '91',
      vnp_Message: 'Transaction not found',
      vnp_TmnCode: process.env.VNPAY_TMN_CODE,
      vnp_TxnRef: seed.gatewayReference,
      vnp_Amount: String(seed.totalAmount * 100),
      vnp_BankCode: 'NCB',
      vnp_PayDate: '20260803194000',
      vnp_TransactionNo: '',
      vnp_TransactionType: '02',
      vnp_TransactionStatus: '02',
      vnp_OrderInfo: requestBody.vnp_OrderInfo,
    };
    response.vnp_SecureHash = signPipeFields(response, REFUND_RESPONSE_FIELDS, SECRET);
    return { ok: true, text: async () => JSON.stringify(response) };
  };
  try {
    const cancelPromise = fetch(`${baseUrl}/api/v1/admin/orders/${seed.orderId}/cancel`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenFor(seed.admin, ['admin'])}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'Hoàn tiền kiểm thử đua finalizer' }),
    });
    await entered;

    const [[inFlight]] = await pool.query(
      'SELECT id, status FROM payment_refunds WHERE order_id = ? ORDER BY id DESC LIMIT 1',
      [seed.orderId],
    );
    assert.equal(inFlight.status, 'initiated');

    const manual = await adminPost({ ...seed, refundId: inFlight.id }, inFlight.id, 'resolve', {
      resolution: 'succeeded',
      reason: 'Gateway portal shows refund completed',
      gatewayTxnId: seed.gatewayTxnNo,
    });
    assert.equal(manual.status, 200);

    releaseGateway();
    const cancelResponse = await cancelPromise;
    const cancelBody = await cancelResponse.json().catch(() => ({}));
    assert.equal(cancelResponse.status, 200);
    assert.equal(cancelBody.refund.status, 'succeeded');
    assert.equal(cancelBody.refund.transactionNo, seed.gatewayTxnNo);

    const [[refund]] = await pool.query(
      'SELECT status, gateway_txn_id, failure_reason FROM payment_refunds WHERE id = ?',
      [inFlight.id],
    );
    assert.equal(refund.status, 'succeeded');
    assert.equal(refund.gateway_txn_id, seed.gatewayTxnNo);
    assert.equal(refund.failure_reason, null);

    const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
    assert.equal(order.status, 'cancelled');
    assert.equal(order.payment_status, 'refunded');

    const [cancels] = await pool.query(
      "SELECT id FROM audit_logs WHERE action = 'huy_don_hang' AND target_type = 'order' AND target_id = ?",
      [String(seed.orderId)],
    );
    assert.equal(cancels.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
