import 'dotenv/config';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.VNPAY_TMN_CODE = process.env.VNPAY_TMN_CODE || 'TESTTMN01';
process.env.VNPAY_HASH_SECRET = process.env.VNPAY_HASH_SECRET || 'test-hash-secret-for-vnpay';
process.env.VNPAY_URL = process.env.VNPAY_URL || 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html';
process.env.VNPAY_RETURN_URL = process.env.VNPAY_RETURN_URL || 'http://localhost:5173/app/checkout/vnpay/return';

const { default: pool } = await import('../db/pool.js');
const { ensureWave5Schema } = await import('../lib/wave5Schema.js');
const { default: paymentsRoutes } = await import('./payments.routes.js');
const { signQueryParams } = await import('../lib/vnpay.js');

const SECRET = process.env.VNPAY_HASH_SECRET;
const TMN_CODE = process.env.VNPAY_TMN_CODE;

let server;
let baseUrl;
let seedCounter = 0;

async function seedPendingPayment() {
  seedCounter += 1;
  const suffix = `${Date.now()}${seedCounter}`;
  const totalAmount = 115000;

  const [customerResult] = await pool.query(
    `INSERT INTO users (email, password_hash, full_name, primary_role, status)
     VALUES (?, 'hash', 'Khách kiểm thử VNPay', 'customer', 'active')`,
    [`vnpay-customer-${suffix}@example.com`],
  );
  const customerId = customerResult.insertId;

  const [merchantResult] = await pool.query(
    `INSERT INTO users (email, password_hash, full_name, primary_role, status)
     VALUES (?, 'hash', 'Chủ quán VNPay', 'merchant', 'active')`,
    [`vnpay-merchant-${suffix}@example.com`],
  );
  const merchantId = merchantResult.insertId;

  const [restaurantResult] = await pool.query(
    `INSERT INTO restaurants (owner_user_id, name, slug, phone, city, district, address_line, status)
     VALUES (?, 'Nhà hàng VNPay', ?, '0901000999', 'Hồ Chí Minh', 'Q.1', '1 Đường Kiểm thử', 'active')`,
    [merchantId, `nha-hang-vnpay-${suffix}`],
  );
  const restaurantId = restaurantResult.insertId;

  const [voucherResult] = await pool.query(
    `INSERT INTO vouchers (restaurant_id, created_by_user_id, code, name, discount_type, discount_value, starts_at, ends_at, status)
     VALUES (?, ?, ?, 'Giảm thử nghiệm', 'fixed', 10000, NOW() - INTERVAL 1 DAY, NOW() + INTERVAL 7 DAY, 'active')`,
    [restaurantId, merchantId, `VNPAY${suffix}`.slice(0, 40)],
  );
  const voucherId = voucherResult.insertId;

  const orderCode = `VN${suffix}`.slice(0, 20);
  const [orderResult] = await pool.query(
    `INSERT INTO orders (
       order_code, customer_id, restaurant_id, voucher_id, delivery_address_snapshot,
       delivery_lat, delivery_lng, pickup_lat, pickup_lng,
       subtotal, delivery_fee, discount_amount, total_amount,
       status, payment_method, payment_status
     ) VALUES (?, ?, ?, ?, '1 Đường Kiểm thử', 10.779, 106.699, 10.779, 106.699,
       125000, 0, 10000, ?, 'pending_payment', 'vnpay', 'unpaid')`,
    [orderCode, customerId, restaurantId, voucherId, totalAmount],
  );
  const orderId = orderResult.insertId;

  await pool.query(
    `INSERT INTO voucher_redemptions (voucher_id, customer_id, order_id, discount_amount, status)
     VALUES (?, ?, ?, 10000, 'reserved')`,
    [voucherId, customerId, orderId],
  );

  const txnRef = `${orderCode}-1`;
  const [paymentResult] = await pool.query(
    `INSERT INTO payments (order_id, method, amount, currency, gateway, gateway_reference, status, gateway_created_at)
     VALUES (?, 'vnpay', ?, 'VND', 'vnpay', ?, 'pending', NOW())`,
    [orderId, totalAmount, txnRef],
  );

  return {
    customerId,
    merchantId,
    restaurantId,
    voucherId,
    orderId,
    orderCode,
    paymentId: paymentResult.insertId,
    txnRef,
    totalAmount,
  };
}

function signedParams(seed, overrides = {}) {
  const params = {
    vnp_TmnCode: TMN_CODE,
    vnp_TxnRef: seed.txnRef,
    vnp_Amount: String(seed.totalAmount * 100),
    vnp_ResponseCode: '24',
    vnp_TransactionStatus: '00',
    vnp_TransactionNo: '14123456',
    ...overrides,
  };
  params.vnp_SecureHash = signQueryParams(params, SECRET);
  return params;
}

async function fetchJson(path, params) {
  const query = new URLSearchParams(params).toString();
  const response = await fetch(`${baseUrl}${path}?${query}`);
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
}

async function assertFailedPaymentState(seed) {
  const [[payment]] = await pool.query('SELECT status FROM payments WHERE id = ?', [seed.paymentId]);
  assert.equal(payment.status, 'failed');

  const [[order]] = await pool.query(
    'SELECT status, payment_status FROM orders WHERE id = ?',
    [seed.orderId],
  );
  assert.equal(order.status, 'payment_failed');
  assert.equal(order.payment_status, 'failed');

  const [[redemption]] = await pool.query(
    'SELECT status FROM voucher_redemptions WHERE order_id = ?',
    [seed.orderId],
  );
  assert.equal(redemption.status, 'released');

  const [notifications] = await pool.query(
    "SELECT type FROM notifications WHERE user_id = ? AND type = 'payment_failed'",
    [seed.customerId],
  );
  assert.equal(notifications.length, 1);
}

before(async () => {
  await ensureWave5Schema(pool);
  const app = express();
  app.use(express.json());
  app.use('/api/v1/payments', paymentsRoutes);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test('VNPay failed IPN (cancelled, code 24) commits payment_failed state without crashing', async () => {
  const seed = await seedPendingPayment();
  const { status, body } = await fetchJson('/api/v1/payments/vnpay/ipn', signedParams(seed));

  assert.equal(status, 200);
  assert.equal(body.RspCode, '00');
  await assertFailedPaymentState(seed);
});

test('VNPay failed return (cancelled, code 24) commits payment_failed state without crashing', async () => {
  const seed = await seedPendingPayment();
  const { status, body } = await fetchJson('/api/v1/payments/vnpay/return', signedParams(seed));

  assert.equal(status, 200);
  assert.equal(body.success, false);
  assert.equal(body.paymentStatus, 'failed');
  await assertFailedPaymentState(seed);
});

test('VNPay successful IPN still places the order and redeems the voucher', async () => {
  const seed = await seedPendingPayment();
  const params = signedParams(seed, { vnp_ResponseCode: '00', vnp_TransactionStatus: '00' });
  const { status, body } = await fetchJson('/api/v1/payments/vnpay/ipn', params);

  assert.equal(status, 200);
  assert.equal(body.RspCode, '00');

  const [[order]] = await pool.query(
    'SELECT status, payment_status FROM orders WHERE id = ?',
    [seed.orderId],
  );
  assert.equal(order.status, 'placed');
  assert.equal(order.payment_status, 'paid');

  const [[redemption]] = await pool.query(
    'SELECT status FROM voucher_redemptions WHERE order_id = ?',
    [seed.orderId],
  );
  assert.equal(redemption.status, 'redeemed');
});

test('invalid-signature VNPay return rejects before any DB lock or mutation', async () => {
  const seed = await seedPendingPayment();
  const params = signedParams(seed);
  params.vnp_SecureHash = '0'.repeat(128);

  const known = await fetchJson('/api/v1/payments/vnpay/return', params);
  assert.equal(known.status, 400);

  const [[payment]] = await pool.query('SELECT status FROM payments WHERE id = ?', [seed.paymentId]);
  assert.equal(payment.status, 'pending');
  const [[order]] = await pool.query('SELECT status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'pending_payment');
});

async function seedAdminUser() {
  seedCounter += 1;
  const suffix = `${Date.now()}${seedCounter}`;
  const [result] = await pool.query(
    `INSERT INTO users (email, password_hash, full_name, primary_role, status)
     VALUES (?, 'hash', 'Quản trị viên VNPay', 'admin', 'active')`,
    [`vnpay-admin-${suffix}@example.com`],
  );
  await pool.query(
    "INSERT INTO user_roles (user_id, role) VALUES (?, 'admin')",
    [result.insertId],
  );
  return result.insertId;
}

test('VNPay retry success after failure transitions payment_failed to placed', async () => {
  const seed = await seedPendingPayment();

  // First attempt failed: order is payment_failed, voucher released.
  await pool.query("UPDATE payments SET status = 'failed' WHERE id = ?", [seed.paymentId]);
  await pool.query(
    "UPDATE orders SET status = 'payment_failed', payment_status = 'failed' WHERE id = ?",
    [seed.orderId],
  );
  await pool.query(
    "UPDATE voucher_redemptions SET status = 'released', released_at = NOW() WHERE order_id = ?",
    [seed.orderId],
  );

  // Retry creates a fresh pending payment (as createVnpayPayment does) and
  // re-reserves the voucher.
  const retryTxnRef = `${seed.orderCode}-2`;
  const [retryPayment] = await pool.query(
    `INSERT INTO payments (order_id, method, amount, currency, gateway, gateway_reference, status, gateway_created_at)
     VALUES (?, 'vnpay', ?, 'VND', 'vnpay', ?, 'pending', NOW())`,
    [seed.orderId, seed.totalAmount, retryTxnRef],
  );
  await pool.query(
    "UPDATE voucher_redemptions SET status = 'reserved', released_at = NULL, redeemed_at = NULL WHERE order_id = ?",
    [seed.orderId],
  );
  await pool.query("UPDATE orders SET payment_status = 'unpaid' WHERE id = ?", [seed.orderId]);

  const params = signedParams(
    { ...seed, txnRef: retryTxnRef },
    { vnp_ResponseCode: '00', vnp_TransactionStatus: '00' },
  );
  const { status, body } = await fetchJson('/api/v1/payments/vnpay/ipn', params);
  assert.equal(status, 200);
  assert.equal(body.RspCode, '00');

  const [[order]] = await pool.query(
    'SELECT status, payment_status FROM orders WHERE id = ?',
    [seed.orderId],
  );
  assert.equal(order.status, 'placed');
  assert.equal(order.payment_status, 'paid');

  const [[payment]] = await pool.query('SELECT status FROM payments WHERE id = ?', [retryPayment.insertId]);
  assert.equal(payment.status, 'succeeded');

  const [[redemption]] = await pool.query(
    'SELECT status FROM voucher_redemptions WHERE order_id = ?',
    [seed.orderId],
  );
  assert.equal(redemption.status, 'redeemed');
});

test('late valid IPN on expired order records payment, keeps state, flags refund', async () => {
  const seed = await seedPendingPayment();
  const adminId = await seedAdminUser();

  // Expiry worker ran first: order expired, payment failed, voucher released.
  await pool.query(
    "UPDATE orders SET status = 'expired', payment_status = 'failed' WHERE id = ?",
    [seed.orderId],
  );
  await pool.query("UPDATE payments SET status = 'failed' WHERE id = ?", [seed.paymentId]);
  await pool.query(
    "UPDATE voucher_redemptions SET status = 'released', released_at = NOW() WHERE order_id = ?",
    [seed.orderId],
  );

  const params = signedParams(seed, { vnp_ResponseCode: '00', vnp_TransactionStatus: '00' });
  const { status, body } = await fetchJson('/api/v1/payments/vnpay/ipn', params);
  assert.equal(status, 200);
  assert.equal(body.RspCode, '00');

  const [[payment]] = await pool.query('SELECT status FROM payments WHERE id = ?', [seed.paymentId]);
  assert.equal(payment.status, 'succeeded');

  const [[order]] = await pool.query(
    'SELECT status, payment_status FROM orders WHERE id = ?',
    [seed.orderId],
  );
  assert.equal(order.status, 'expired');
  assert.equal(order.payment_status, 'paid');

  const [[redemption]] = await pool.query(
    'SELECT status FROM voucher_redemptions WHERE order_id = ?',
    [seed.orderId],
  );
  assert.equal(redemption.status, 'released');

  const [alerts] = await pool.query(
    "SELECT id FROM notifications WHERE user_id = ? AND type = 'late_payment_requires_refund'",
    [adminId],
  );
  assert.equal(alerts.length, 1);

  const [audits] = await pool.query(
    "SELECT id FROM audit_logs WHERE action = 'late_payment_requires_refund' AND target_type = 'order' AND target_id = ?",
    [String(seed.orderId)],
  );
  assert.ok(audits.length >= 1);

  const [merchantAlerts] = await pool.query(
    "SELECT id FROM notifications WHERE user_id = ? AND type = 'order_placed' AND body LIKE ?",
    [seed.merchantId, `%${seed.orderCode}%`],
  );
  assert.equal(merchantAlerts.length, 0);
});

test('late valid return on cancelled order flags refund without resurrecting it', async () => {
  const seed = await seedPendingPayment();
  const adminId = await seedAdminUser();

  await pool.query(
    "UPDATE orders SET status = 'cancelled', payment_status = 'failed' WHERE id = ?",
    [seed.orderId],
  );
  await pool.query("UPDATE payments SET status = 'failed' WHERE id = ?", [seed.paymentId]);
  await pool.query(
    "UPDATE voucher_redemptions SET status = 'released', released_at = NOW() WHERE order_id = ?",
    [seed.orderId],
  );

  const params = signedParams(seed, { vnp_ResponseCode: '00', vnp_TransactionStatus: '00' });
  const { status, body } = await fetchJson('/api/v1/payments/vnpay/return', params);
  assert.equal(status, 200);
  assert.equal(body.success, true);
  assert.equal(body.latePayment, true);
  assert.equal(body.requiresRefund, true);

  const [[order]] = await pool.query(
    'SELECT status, payment_status FROM orders WHERE id = ?',
    [seed.orderId],
  );
  assert.equal(order.status, 'cancelled');
  assert.equal(order.payment_status, 'paid');

  const [alerts] = await pool.query(
    "SELECT id FROM notifications WHERE user_id = ? AND type = 'late_payment_requires_refund'",
    [adminId],
  );
  assert.equal(alerts.length, 1);
});

test('extra capture on an already paid order raises the refund alert', async () => {
  const seed = await seedPendingPayment();
  const adminId = await seedAdminUser();

  // Order was already paid through the first attempt.
  await pool.query("UPDATE payments SET status = 'succeeded' WHERE id = ?", [seed.paymentId]);
  await pool.query(
    "UPDATE orders SET status = 'placed', payment_status = 'paid' WHERE id = ?",
    [seed.orderId],
  );
  await pool.query(
    "UPDATE voucher_redemptions SET status = 'redeemed', redeemed_at = NOW() WHERE order_id = ?",
    [seed.orderId],
  );

  // A second VNPay payment for the same order captures successfully.
  const secondTxnRef = `${seed.orderCode}-2`;
  const [secondPayment] = await pool.query(
    `INSERT INTO payments (order_id, method, amount, currency, gateway, gateway_reference, status, gateway_created_at)
     VALUES (?, 'vnpay', ?, 'VND', 'vnpay', ?, 'pending', NOW())`,
    [seed.orderId, seed.totalAmount, secondTxnRef],
  );
  const params = signedParams(
    { ...seed, txnRef: secondTxnRef },
    { vnp_ResponseCode: '00', vnp_TransactionStatus: '00' },
  );
  const { status, body } = await fetchJson('/api/v1/payments/vnpay/ipn', params);
  assert.equal(status, 200);
  assert.equal(body.RspCode, '00');

  const [[payment]] = await pool.query('SELECT status FROM payments WHERE id = ?', [secondPayment.insertId]);
  assert.equal(payment.status, 'succeeded');

  const [[order]] = await pool.query(
    'SELECT status, payment_status FROM orders WHERE id = ?',
    [seed.orderId],
  );
  assert.equal(order.status, 'placed');
  assert.equal(order.payment_status, 'paid');

  const [alerts] = await pool.query(
    "SELECT id FROM notifications WHERE user_id = ? AND type = 'late_payment_requires_refund'",
    [adminId],
  );
  assert.equal(alerts.length, 1);

  const [merchantAlerts] = await pool.query(
    "SELECT id FROM notifications WHERE user_id = ? AND type = 'order_placed' AND body LIKE ?",
    [seed.merchantId, `%${seed.orderCode}%`],
  );
  assert.equal(merchantAlerts.length, 0);
});

test('repeat return after late IPN still reports latePayment without re-alerting', async () => {
  const seed = await seedPendingPayment();
  const adminId = await seedAdminUser();

  await pool.query(
    "UPDATE orders SET status = 'expired', payment_status = 'failed' WHERE id = ?",
    [seed.orderId],
  );
  await pool.query("UPDATE payments SET status = 'failed' WHERE id = ?", [seed.paymentId]);
  await pool.query(
    "UPDATE voucher_redemptions SET status = 'released', released_at = NOW() WHERE order_id = ?",
    [seed.orderId],
  );

  const params = signedParams(seed, { vnp_ResponseCode: '00', vnp_TransactionStatus: '00' });
  const ipn = await fetchJson('/api/v1/payments/vnpay/ipn', params);
  assert.equal(ipn.body.RspCode, '00');

  const ret = await fetchJson('/api/v1/payments/vnpay/return', params);
  assert.equal(ret.status, 200);
  assert.equal(ret.body.success, true);
  assert.equal(ret.body.latePayment, true);
  assert.equal(ret.body.requiresRefund, true);

  const [alerts] = await pool.query(
    "SELECT id FROM notifications WHERE user_id = ? AND type = 'late_payment_requires_refund'",
    [adminId],
  );
  assert.equal(alerts.length, 1);
});

test('invalid-signature return for an unknown transaction rejects with 400, not a DB lookup 404', async () => {
  const params = {
    vnp_TmnCode: TMN_CODE,
    vnp_TxnRef: `UNKNOWN-${Date.now()}`,
    vnp_Amount: '11500000',
    vnp_ResponseCode: '00',
    vnp_TransactionStatus: '00',
    vnp_SecureHash: 'f'.repeat(128),
  };
  const { status } = await fetchJson('/api/v1/payments/vnpay/return', params);
  assert.equal(status, 400);
});
