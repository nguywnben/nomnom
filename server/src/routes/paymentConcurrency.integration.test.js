import 'dotenv/config';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-payment-concurrency-tests';
process.env.VNPAY_TMN_CODE = process.env.VNPAY_TMN_CODE || 'TESTTMN01';
process.env.VNPAY_HASH_SECRET = process.env.VNPAY_HASH_SECRET || 'test-hash-secret-for-vnpay';
process.env.VNPAY_API_URL = process.env.VNPAY_API_URL || 'https://gateway.invalid/refund';

const { default: pool } = await import('../db/pool.js');
const { ensureWave5Schema } = await import('../lib/wave5Schema.js');
const { signAccessToken } = await import('../lib/auth.js');
const { creditMerchantForDeliveredOrder } = await import('../lib/merchantOrders.js');
const { signPipeFields } = await import('../lib/vnpay.js');
const { generateOrderCode } = await import('./orders.routes.js');
const { default: meRoutes } = await import('./me.routes.js');
const { default: merchantFinanceRoutes } = await import('./merchant-finance.routes.js');
const { default: adminRoutes } = await import('./admin.routes.js');

const SECRET = process.env.VNPAY_HASH_SECRET;
const REFUND_RESPONSE_FIELDS = [
  'vnp_ResponseId', 'vnp_Command', 'vnp_ResponseCode', 'vnp_Message', 'vnp_TmnCode',
  'vnp_TxnRef', 'vnp_Amount', 'vnp_BankCode', 'vnp_PayDate', 'vnp_TransactionNo',
  'vnp_TransactionType', 'vnp_TransactionStatus', 'vnp_OrderInfo',
];

let server;
let baseUrl;
let seedCounter = 0;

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

async function seedRestaurant(ownerId) {
  seedCounter += 1;
  const suffix = `${Date.now()}${seedCounter}`;
  const [result] = await pool.query(
    `INSERT INTO restaurants (owner_user_id, name, slug, phone, city, district, address_line, status)
     VALUES (?, 'Quán kiểm thử concurrency', ?, '0901000999', 'Hồ Chí Minh', 'Q.1', '1 Đường Kiểm thử', 'active')`,
    [ownerId, `concurrency-${suffix}`],
  );
  return result.insertId;
}

async function seedOrder({ customerId, restaurantId, orderCode, status, paymentMethod, paymentStatus, totalAmount = 115000, merchantEarning = 0 }) {
  const [result] = await pool.query(
    `INSERT INTO orders (
       order_code, customer_id, restaurant_id, delivery_address_snapshot,
       delivery_lat, delivery_lng, pickup_lat, pickup_lng,
       subtotal, delivery_fee, discount_amount, total_amount, merchant_earning,
       status, payment_method, payment_status
     ) VALUES (?, ?, ?, '1 Đường Kiểm thử', 10.779, 106.699, 10.779, 106.699,
       ?, 0, 0, ?, ?, ?, ?, ?)`,
    [orderCode, customerId, restaurantId, totalAmount, totalAmount, merchantEarning, status, paymentMethod, paymentStatus],
  );
  return result.insertId;
}

before(async () => {
  await ensureWave5Schema(pool);
  const app = express();
  app.use(express.json());
  app.use('/api/v1/me', meRoutes);
  app.use('/api/v1/merchant/me', merchantFinanceRoutes);
  app.use('/api/v1/admin', adminRoutes);
  app.use((err, _req, res, _next) => {
    const status = err.status ?? 500;
    if (status === 500) console.error('[concurrency-test]', err);
    res.status(status).json({ error: status === 500 ? 'Internal error' : err.message });
  });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test('customer COD cancel releases a redeemed voucher redemption', async () => {
  const customer = await seedUser({ role: 'customer', prefix: 'cod-customer' });
  const merchant = await seedUser({ role: 'merchant', prefix: 'cod-merchant' });
  const restaurantId = await seedRestaurant(merchant.id);
  seedCounter += 1;
  const suffix = `${Date.now()}${seedCounter}`;

  const [voucherResult] = await pool.query(
    `INSERT INTO vouchers (restaurant_id, created_by_user_id, code, name, discount_type, discount_value, starts_at, ends_at, status)
     VALUES (?, ?, ?, 'Giảm COD', 'fixed', 10000, NOW() - INTERVAL 1 DAY, NOW() + INTERVAL 7 DAY, 'active')`,
    [restaurantId, merchant.id, `COD${suffix}`.slice(0, 40)],
  );
  const orderId = await seedOrder({
    customerId: customer.id,
    restaurantId,
    orderCode: `COD${suffix}`.slice(0, 20),
    status: 'placed',
    paymentMethod: 'cod',
    paymentStatus: 'unpaid',
  });
  await pool.query('UPDATE orders SET voucher_id = ? WHERE id = ?', [voucherResult.insertId, orderId]);
  await pool.query(
    `INSERT INTO voucher_redemptions (voucher_id, customer_id, order_id, discount_amount, status, redeemed_at)
     VALUES (?, ?, ?, 10000, 'redeemed', NOW())`,
    [voucherResult.insertId, customer.id, orderId],
  );

  const response = await fetch(`${baseUrl}/api/v1/me/orders/${orderId}/cancel`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenFor(customer, ['customer'])}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ reason: 'Khách đổi ý' }),
  });
  assert.equal(response.status, 200);

  const [[redemption]] = await pool.query(
    'SELECT status FROM voucher_redemptions WHERE order_id = ?',
    [orderId],
  );
  assert.equal(redemption.status, 'released');

  const [[order]] = await pool.query('SELECT status FROM orders WHERE id = ?', [orderId]);
  assert.equal(order.status, 'cancelled');
});

test('concurrent merchant wallet credit for one delivered order lands exactly once', async () => {
  const merchant = await seedUser({ role: 'merchant', prefix: 'wallet-merchant' });
  const customer = await seedUser({ role: 'customer', prefix: 'wallet-customer' });
  const restaurantId = await seedRestaurant(merchant.id);
  seedCounter += 1;
  const suffix = `${Date.now()}${seedCounter}`;

  const [walletResult] = await pool.query(
    "INSERT INTO wallets (user_id, owner_type, balance, total_earned) VALUES (?, 'merchant', 500000, 500000)",
    [merchant.id],
  );
  const walletId = walletResult.insertId;

  const orderId = await seedOrder({
    customerId: customer.id,
    restaurantId,
    orderCode: `WAL${suffix}`.slice(0, 20),
    status: 'delivered',
    paymentMethod: 'cod',
    paymentStatus: 'paid',
    merchantEarning: 85000,
  });
  const [orderRows] = await pool.query('SELECT * FROM orders WHERE id = ? LIMIT 1', [orderId]);
  const order = orderRows[0];

  async function creditOnce() {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await creditMerchantForDeliveredOrder(conn, order);
      await conn.commit();
    } catch (error) {
      await conn.rollback();
      throw error;
    } finally {
      conn.release();
    }
  }

  await Promise.all([creditOnce(), creditOnce()]);
  await creditOnce();

  const [[wallet]] = await pool.query('SELECT balance, total_earned FROM wallets WHERE id = ?', [walletId]);
  assert.equal(Number(wallet.balance), 585000);
  assert.equal(Number(wallet.total_earned), 585000);

  const [[countRow]] = await pool.query(
    "SELECT COUNT(*) AS n FROM wallet_transactions WHERE wallet_id = ? AND reference_type = 'order' AND reference_id = ? AND tx_type = 'order_earning'",
    [walletId, orderId],
  );
  assert.equal(Number(countRow.n), 1);

  // DB-level guarantee: a raw duplicate insert is rejected by the unique key.
  await assert.rejects(
    pool.query(
      `INSERT INTO wallet_transactions (wallet_id, direction, amount, balance_after, tx_type, reference_type, reference_id, description)
       VALUES (?, 'credit', 85000, 670000, 'order_earning', 'order', ?, 'duplicate')`,
      [walletId, orderId],
    ),
    (error) => error.code === 'ER_DUP_ENTRY',
  );
});

test('GET merchant wallet is read-only: no lock, no pending_balance mutation', async () => {
  const merchant = await seedUser({ role: 'merchant', prefix: 'getwallet-merchant' });
  const restaurantId = await seedRestaurant(merchant.id);

  const [walletResult] = await pool.query(
    "INSERT INTO wallets (user_id, owner_type, balance, pending_balance, total_earned) VALUES (?, 'merchant', 500000, 999, 500000)",
    [merchant.id],
  );
  const walletId = walletResult.insertId;
  await pool.query(
    `INSERT INTO payout_requests (wallet_id, user_id, amount, bank_account_no, bank_name, bank_account_holder, status)
     VALUES (?, ?, 50000, '0123456789', 'Bank', 'Chu tai khoan', 'pending')`,
    [walletId, merchant.id],
  );

  // Hold the wallet row lock on another connection; the GET must not block.
  const lockConn = await pool.getConnection();
  await lockConn.beginTransaction();
  await lockConn.query('SELECT id FROM wallets WHERE id = ? FOR UPDATE', [walletId]);

  let response;
  try {
    response = await fetch(`${baseUrl}/api/v1/merchant/me/wallet`, {
      headers: { Authorization: `Bearer ${tokenFor(merchant, ['merchant'])}` },
    });
  } finally {
    await lockConn.rollback();
    lockConn.release();
  }

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.wallet.pendingBalance, 50000);
  assert.equal(body.wallet.availableBalance, 450000);

  const [[walletAfter]] = await pool.query('SELECT pending_balance FROM wallets WHERE id = ?', [walletId]);
  assert.equal(Number(walletAfter.pending_balance), 999);

  // A merchant with no wallet row yet gets a zero wallet and none is created.
  const noWalletMerchant = await seedUser({ role: 'merchant', prefix: 'nowallet-merchant' });
  await seedRestaurant(noWalletMerchant.id);
  const emptyResponse = await fetch(`${baseUrl}/api/v1/merchant/me/wallet`, {
    headers: { Authorization: `Bearer ${tokenFor(noWalletMerchant, ['merchant'])}` },
  });
  assert.equal(emptyResponse.status, 200);
  const emptyBody = await emptyResponse.json();
  assert.equal(emptyBody.wallet.balance, 0);
  assert.equal(emptyBody.wallet.id, null);

  const [[created]] = await pool.query(
    "SELECT COUNT(*) AS n FROM wallets WHERE user_id = ? AND owner_type = 'merchant'",
    [noWalletMerchant.id],
  );
  assert.equal(Number(created.n), 0);
});

test('order codes use the ORD-XXXXX format from the crypto alphabet', () => {
  for (let i = 0; i < 200; i++) {
    assert.match(generateOrderCode(), /^ORD-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}$/);
  }
});

test('admin VNPay refund initiation holds no InnoDB locks across the HTTP call', async () => {
  const admin = await seedUser({ role: 'admin', prefix: 'refund-admin' });
  const customer = await seedUser({ role: 'customer', prefix: 'refund-customer' });
  const merchant = await seedUser({ role: 'merchant', prefix: 'refund-merchant' });
  const restaurantId = await seedRestaurant(merchant.id);
  seedCounter += 1;
  const suffix = `${Date.now()}${seedCounter}`;
  const orderCode = `RFD${suffix}`.slice(0, 20);
  const totalAmount = 115000;

  const orderId = await seedOrder({
    customerId: customer.id,
    restaurantId,
    orderCode,
    status: 'placed',
    paymentMethod: 'vnpay',
    paymentStatus: 'paid',
    totalAmount,
  });
  const gatewayReference = `${orderCode}-1`;
  await pool.query(
    `INSERT INTO payments (order_id, method, amount, currency, gateway, gateway_reference, gateway_txn_id, status, paid_at, gateway_created_at)
     VALUES (?, 'vnpay', ?, 'VND', 'vnpay', ?, '14123456', 'succeeded', NOW(), NOW())`,
    [orderId, totalAmount, gatewayReference],
  );

  const observed = {};
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('gateway.invalid')) {
      return originalFetch(url, options);
    }
    // While the gateway call is in flight, phase 1 must already be committed:
    // the initiated refund row is visible and the order row lock is free.
    const conn = await pool.getConnection();
    try {
      await conn.query('SET SESSION innodb_lock_wait_timeout = 2');
      const [[refund]] = await conn.query(
        'SELECT status FROM payment_refunds WHERE order_id = ? ORDER BY id DESC LIMIT 1',
        [orderId],
      );
      observed.refundStatusDuringFetch = refund?.status ?? null;
      await conn.beginTransaction();
      const [locked] = await conn.query('SELECT id FROM orders WHERE id = ? FOR UPDATE', [orderId]);
      observed.orderLockAcquired = locked.length === 1;
      await conn.rollback();
    } catch (error) {
      observed.probeError = error.code || error.message;
    } finally {
      conn.release();
    }

    const requestBody = JSON.parse(options.body);
    const gatewayResponse = {
      vnp_ResponseId: 'test-response-id',
      vnp_Command: 'refund',
      vnp_ResponseCode: '00',
      vnp_Message: 'Success',
      vnp_TmnCode: process.env.VNPAY_TMN_CODE,
      vnp_TxnRef: gatewayReference,
      vnp_Amount: String(totalAmount * 100),
      vnp_TransactionNo: '14000099',
      vnp_TransactionType: '02',
      vnp_TransactionStatus: '00',
      vnp_RequestId: requestBody.vnp_RequestId,
      vnp_OrderInfo: requestBody.vnp_OrderInfo,
    };
    gatewayResponse.vnp_SecureHash = signPipeFields(gatewayResponse, REFUND_RESPONSE_FIELDS, SECRET);
    return {
      ok: true,
      text: async () => JSON.stringify(gatewayResponse),
    };
  };

  let response;
  try {
    response = await fetch(`${baseUrl}/api/v1/admin/orders/${orderId}/cancel`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenFor(admin, ['admin'])}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'Hoàn tiền kiểm thử' }),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.refund.status, 'succeeded');
  assert.equal(body.refund.transactionNo, '14000099');

  assert.equal(observed.refundStatusDuringFetch, 'initiated');
  assert.equal(observed.orderLockAcquired, true);
  assert.equal(observed.probeError, undefined);

  const [[order]] = await pool.query(
    'SELECT status, payment_status FROM orders WHERE id = ?',
    [orderId],
  );
  assert.equal(order.status, 'cancelled');
  assert.equal(order.payment_status, 'refunded');

  const [refunds] = await pool.query(
    'SELECT status, gateway_txn_id FROM payment_refunds WHERE order_id = ?',
    [orderId],
  );
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].status, 'succeeded');
  assert.equal(refunds[0].gateway_txn_id, '14000099');
});

async function seedPaidVnpayOrder(prefix) {
  const admin = await seedUser({ role: 'admin', prefix: `${prefix}-admin` });
  const customer = await seedUser({ role: 'customer', prefix: `${prefix}-customer` });
  const merchant = await seedUser({ role: 'merchant', prefix: `${prefix}-merchant` });
  const restaurantId = await seedRestaurant(merchant.id);
  seedCounter += 1;
  const suffix = `${Date.now()}${seedCounter}`;
  const orderCode = `${prefix}`.slice(0, 3).toUpperCase() + suffix;
  const totalAmount = 115000;
  const orderId = await seedOrder({
    customerId: customer.id,
    restaurantId,
    orderCode: orderCode.slice(0, 20),
    status: 'placed',
    paymentMethod: 'vnpay',
    paymentStatus: 'paid',
    totalAmount,
  });
  const gatewayReference = `${orderCode.slice(0, 20)}-1`;
  await pool.query(
    `INSERT INTO payments (order_id, method, amount, currency, gateway, gateway_reference, gateway_txn_id, status, paid_at, gateway_created_at)
     VALUES (?, 'vnpay', ?, 'VND', 'vnpay', ?, '14123456', 'succeeded', NOW(), NOW())`,
    [orderId, totalAmount, gatewayReference],
  );
  return { admin, orderId, gatewayReference, totalAmount };
}

function refundGatewayResponse(seed, requestBody, overrides = {}, { sign = true } = {}) {
  const response = {
    vnp_ResponseId: 'test-response-id',
    vnp_Command: 'refund',
    vnp_ResponseCode: '00',
    vnp_Message: 'Success',
    vnp_TmnCode: process.env.VNPAY_TMN_CODE,
    vnp_TxnRef: seed.gatewayReference,
    vnp_Amount: String(seed.totalAmount * 100),
    vnp_TransactionNo: '14000099',
    vnp_TransactionType: '02',
    vnp_TransactionStatus: '00',
    vnp_RequestId: requestBody.vnp_RequestId,
    vnp_OrderInfo: requestBody.vnp_OrderInfo,
    ...overrides,
  };
  response.vnp_SecureHash = sign
    ? signPipeFields(response, REFUND_RESPONSE_FIELDS, SECRET)
    : '0'.repeat(128);
  return response;
}

async function cancelWithStubbedGateway(seed, buildResponse, mutateDuringFetch) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('gateway.invalid')) return originalFetch(url, options);
    if (mutateDuringFetch) await mutateDuringFetch();
    const requestBody = JSON.parse(options.body);
    return {
      ok: true,
      text: async () => JSON.stringify(buildResponse(requestBody)),
    };
  };
  try {
    const response = await fetch(`${baseUrl}/api/v1/admin/orders/${seed.orderId}/cancel`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenFor(seed.admin, ['admin'])}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'Hoàn tiền kiểm thử' }),
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('phase 2: refund succeeds after order left cancellable states mid-flight', async () => {
  const seed = await seedPaidVnpayOrder('midflight');

  const { status, body } = await cancelWithStubbedGateway(
    seed,
    (requestBody) => refundGatewayResponse(seed, requestBody),
    async () => {
      await pool.query("UPDATE orders SET status = 'delivering' WHERE id = ?", [seed.orderId]);
    },
  );

  assert.equal(status, 409);
  assert.equal(body.code, 'REFUND_SUCCEEDED_ORDER_NOT_CANCELLABLE');
  assert.equal(body.refund.status, 'succeeded');

  const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'delivering');
  assert.equal(order.payment_status, 'refunded');

  const [refunds] = await pool.query('SELECT status FROM payment_refunds WHERE order_id = ?', [seed.orderId]);
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].status, 'succeeded');

  const [audits] = await pool.query(
    "SELECT id FROM audit_logs WHERE action = 'hoan_tien_khi_don_da_xu_ly' AND target_type = 'order' AND target_id = ?",
    [String(seed.orderId)],
  );
  assert.ok(audits.length >= 1);
});

test('phase 2: refund lands after another actor cancelled the order mid-flight', async () => {
  const seed = await seedPaidVnpayOrder('midcancel');

  const { status, body } = await cancelWithStubbedGateway(
    seed,
    (requestBody) => refundGatewayResponse(seed, requestBody),
    async () => {
      await pool.query("UPDATE orders SET status = 'cancelled' WHERE id = ?", [seed.orderId]);
    },
  );

  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.refund.status, 'succeeded');

  const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'cancelled');
  assert.equal(order.payment_status, 'refunded');

  const [refunds] = await pool.query('SELECT status FROM payment_refunds WHERE order_id = ?', [seed.orderId]);
  assert.equal(refunds[0].status, 'succeeded');

  const [audits] = await pool.query(
    "SELECT id FROM audit_logs WHERE action = 'hoan_tien_khi_don_da_xu_ly' AND target_type = 'order' AND target_id = ?",
    [String(seed.orderId)],
  );
  assert.ok(audits.length >= 1);
});

test('phase 2: signed gateway rejection fails the refund and leaves the order untouched', async () => {
  const seed = await seedPaidVnpayOrder('gwfail');

  const { status, body } = await cancelWithStubbedGateway(
    seed,
    (requestBody) => refundGatewayResponse(seed, requestBody, {
      vnp_ResponseCode: '91',
      vnp_Message: 'Transaction not found',
      vnp_TransactionStatus: '02',
      vnp_TransactionNo: '',
    }),
  );

  assert.equal(status, 502);
  assert.equal(body.code, 'REFUND_REJECTED');

  const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'placed');
  assert.equal(order.payment_status, 'paid');

  const [refunds] = await pool.query('SELECT status FROM payment_refunds WHERE order_id = ?', [seed.orderId]);
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].status, 'failed');
});

test('phase 2: unverifiable gateway response keeps refund initiated and order untouched', async () => {
  const seed = await seedPaidVnpayOrder('gwunver');

  const { status, body } = await cancelWithStubbedGateway(
    seed,
    (requestBody) => refundGatewayResponse(seed, requestBody, {}, { sign: false }),
  );

  assert.equal(status, 202);
  assert.equal(body.code, 'REFUND_RECONCILIATION_REQUIRED');
  assert.equal(body.refund.status, 'initiated');

  const [[order]] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
  assert.equal(order.status, 'placed');
  assert.equal(order.payment_status, 'paid');

  const [refunds] = await pool.query('SELECT status FROM payment_refunds WHERE order_id = ?', [seed.orderId]);
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].status, 'initiated');
});
