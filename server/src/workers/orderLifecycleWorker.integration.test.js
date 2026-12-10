import 'dotenv/config';
import assert from 'node:assert/strict';
import test, { after } from 'node:test';

after(async () => {
  await pool.end();
});

const { default: pool } = await import('../db/pool.js');
const { createWorkerLogger } = await import('../lib/workerLog.js');
const {
  runWorkerTick,
  tryAcquireWorkerLease,
  releaseWorkerLease,
} = await import('./orderLifecycleWorker.js');

function capturingLogger() {
  const lines = [];
  const sink = {
    log: (l) => lines.push(l),
    warn: (l) => lines.push(l),
    error: (l) => lines.push(l),
  };
  return {
    logger: createWorkerLogger({ entryPoint: 'integration-test', instanceId: 'test:1', sink }),
    events: () => lines.map((l) => JSON.parse(l)),
  };
}

const refundStub = async () => ({
  checked: 0, succeeded: 0, failed: 0, stillPending: 0, escalated: 0, errors: [], truncated: false,
});

let seedCounter = 0;

async function seedUser(role, prefix) {
  seedCounter += 1;
  const suffix = `${Date.now()}${seedCounter}`;
  const [result] = await pool.query(
    `INSERT INTO users (email, password_hash, full_name, primary_role, status)
     VALUES (?, 'hash', ?, ?, 'active')`,
    [`${prefix}-${suffix}@example.com`, prefix, role],
  );
  await pool.query('INSERT INTO user_roles (user_id, role) VALUES (?, ?)', [result.insertId, role]);
  return result.insertId;
}

async function seedUnpaidExpiredOrder() {
  seedCounter += 1;
  const suffix = `${Date.now()}${seedCounter}`;
  const customerId = await seedUser('customer', 'worker-customer');
  const merchantId = await seedUser('merchant', 'worker-merchant');
  const [restaurant] = await pool.query(
    `INSERT INTO restaurants (owner_user_id, name, slug, phone, city, district, address_line, status)
     VALUES (?, 'Quán kiểm thử worker', ?, '0901000999', 'Hồ Chí Minh', 'Q.1', '1 Đường Kiểm thử', 'active')`,
    [merchantId, `worker-${suffix}`],
  );
  const orderCode = `WRK${suffix}`.slice(0, 20);
  const [order] = await pool.query(
    `INSERT INTO orders (
       order_code, customer_id, restaurant_id, delivery_address_snapshot,
       delivery_lat, delivery_lng, pickup_lat, pickup_lng,
       subtotal, delivery_fee, discount_amount, total_amount, merchant_earning,
       status, payment_method, payment_status, created_at
     ) VALUES (?, ?, ?, '1 Đường Kiểm thử', 10.779, 106.699, 10.779, 106.699,
       100000, 0, 0, 100000, 0, 'pending_payment', 'cod', 'unpaid', DATE_SUB(NOW(), INTERVAL 31 MINUTE))`,
    [orderCode, customerId, restaurant.insertId],
  );
  return { orderId: order.insertId, orderCode, customerId, merchantId, restaurantId: restaurant.insertId };
}

async function cleanupSeed(seed) {
  await pool.query('DELETE FROM order_status_logs WHERE order_id = ?', [seed.orderId]).catch(() => {});
  await pool.query('DELETE FROM orders WHERE id = ?', [seed.orderId]).catch(() => {});
  await pool.query('DELETE FROM restaurants WHERE id = ?', [seed.restaurantId]).catch(() => {});
  await pool.query('DELETE FROM user_roles WHERE user_id IN (?, ?)', [seed.customerId, seed.merchantId]).catch(() => {});
  await pool.query('DELETE FROM users WHERE id IN (?, ?)', [seed.customerId, seed.merchantId]).catch(() => {});
}

test('worker tick expires unpaid orders against MySQL and writes a heartbeat row', async () => {
  const seed = await seedUnpaidExpiredOrder();
  try {
    const { logger } = capturingLogger();
    const result = await runWorkerTick({
      pool, logger, instanceId: 'integration:1', reconcileDueRefundsFn: refundStub,
    });

    assert.equal(result.leased, true);
    assert.equal(result.sweeps.expire_unpaid_orders.status, 'ok');
    assert.ok(result.sweeps.expire_unpaid_orders.count >= 1);

    const [rows] = await pool.query('SELECT status, payment_status FROM orders WHERE id = ?', [seed.orderId]);
    assert.equal(rows[0].status, 'expired');
    assert.equal(rows[0].payment_status, 'failed');

    const [heartbeats] = await pool.query(
      "SELECT last_status FROM worker_leases WHERE worker_name = 'order-lifecycle'",
    );
    assert.equal(heartbeats.length, 1);
    assert.equal(heartbeats[0].last_status, 'completed');
  } finally {
    await cleanupSeed(seed);
  }
});

test('a contended tick against MySQL skips all sweeps while the lease is held', async () => {
  const leaseConnection = await pool.getConnection();
  try {
    const lease = await tryAcquireWorkerLease(leaseConnection);
    assert.equal(lease.acquired, true);

    const { logger, events } = capturingLogger();
    const result = await runWorkerTick({
      pool, logger, instanceId: 'integration:2', reconcileDueRefundsFn: refundStub,
    });
    assert.equal(result.leased, false);
    assert.deepEqual(result.sweeps, {});
    assert.ok(events().some((e) => e.event === 'worker.lease_contended'));

    await releaseWorkerLease(leaseConnection, lease.lockName);
  } finally {
    leaseConnection.release();
  }

  const { logger } = capturingLogger();
  const after = await runWorkerTick({
    pool, logger, instanceId: 'integration:2', reconcileDueRefundsFn: refundStub,
  });
  assert.equal(after.leased, true, 'lease is acquirable again after release');
});
