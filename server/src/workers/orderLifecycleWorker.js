/**
 * Standalone order-lifecycle + refund-reconciliation worker (Slice 8,
 * PAND-19; audit finding 12).
 *
 * Extracted from the web process (`server/src/index.js`), where all five
 * order sweeps shared ONE transaction inside a `setInterval` — a failure
 * in sweep 4 rolled back deliveries and wallet credits from sweep 2.
 * Here every sweep runs in its own transaction on its own connection,
 * so a failing sweep rolls back only itself and the tick continues.
 * The VNPay `initiated`-refund reconciliation sweep (Slice 6,
 * `reconcileDueRefunds`) runs in the same tick after the order sweeps.
 *
 * Concurrency: a tick holds a MySQL advisory lock
 * (`GET_LOCK('nomnom_order_worker:<database>', 0)`) on a dedicated
 * connection for the whole tick. Exactly one worker process ticks at a
 * time; contenders log `worker.lease_contended` and skip. The lock is
 * session-scoped, so a crashed holder releases it automatically.
 * Each tick also upserts a heartbeat row in `worker_leases`
 * (migration 20261215_worker_leases.sql; best-effort when the table is
 * not migrated yet) and emits structured JSON logs per sweep.
 *
 * Graceful stop: `stop()` prevents new sweeps from starting, lets the
 * in-flight sweep commit/roll back atomically, skips the remaining
 * sweeps, releases the lease, and only then resolves.
 */
import { randomUUID } from 'node:crypto';

import { creditMerchantForDeliveredOrder } from '../lib/merchantOrders.js';
import { canAutomaticallyCancelOrder } from '../lib/orderExpiry.js';
import { reconcileDueRefunds as defaultReconcileDueRefunds } from '../lib/refundReconciliation.js';
import { createWorkerLogger } from '../lib/workerLog.js';

export const WORKER_NAME = 'order-lifecycle';
export const WORKER_LOCK_PREFIX = 'nomnom_order_worker';

/** MySQL lock names are limited to 64 chars; scope the lock to the schema. */
export function workerLockName(database) {
  const suffix = database ? `:${database}` : '';
  return `${WORKER_LOCK_PREFIX}${suffix}`.slice(0, 64);
}

/**
 * Try to take the tick lease on a DEDICATED connection. The connection
 * must stay checked out (not returned to the pool) until release,
 * because GET_LOCK is scoped to the session.
 */
export async function tryAcquireWorkerLease(connection) {
  const [[databaseRow]] = await connection.query('SELECT DATABASE() AS database_name');
  const lockName = workerLockName(databaseRow?.database_name ?? undefined);
  const [[lockRow]] = await connection.query('SELECT GET_LOCK(?, 0) AS locked', [lockName]);
  return { acquired: Number(lockRow?.locked ?? 0) === 1, lockName };
}

export async function releaseWorkerLease(connection, lockName) {
  const [[row]] = await connection.query('SELECT RELEASE_LOCK(?) AS released', [lockName]);
  return Number(row?.released ?? 0);
}

/**
 * Best-effort heartbeat upsert. Never throws: a missing `worker_leases`
 * table (migration not applied yet) must not fail a tick — the caller
 * logs a warning and the structured heartbeat log still proves liveness.
 */
export async function recordWorkerHeartbeat(executor, { logger, tickId, status, instanceId }) {
  try {
    await executor.query(
      `INSERT INTO worker_leases (worker_name, instance_id, last_seen_at, last_tick_at, last_status)
       VALUES (?, ?, NOW(), NOW(), ?)
       ON DUPLICATE KEY UPDATE
         instance_id = VALUES(instance_id),
         last_seen_at = VALUES(last_seen_at),
         last_tick_at = VALUES(last_tick_at),
         last_status = VALUES(last_status)`,
      [WORKER_NAME, String(instanceId ?? '').slice(0, 64) || null, status],
    );
    logger?.info({ event: 'worker.heartbeat', tickId, status }, 'worker heartbeat recorded');
    return true;
  } catch (error) {
    logger?.warn(
      { event: 'worker.heartbeat_failed', tickId, status, error: error?.message ?? String(error), code: error?.code },
      'worker heartbeat failed (did you run npm run db:migrate?)',
    );
    return false;
  }
}

// ---------------------------------------------------------------------------
// Sweeps. Each runs inside the caller's transaction on `connection` and
// returns the number of orders it transitioned. SQL is carried over
// verbatim from the former inline worker in server/src/index.js.
// ---------------------------------------------------------------------------

export async function sweepExpireUnpaidOrders(connection, { batchSize, logger, tickId }) {
  const [expiredOrders] = await connection.query(
    `SELECT id, status FROM orders
     WHERE status IN ('pending_payment', 'payment_failed')
       AND created_at < DATE_SUB(NOW(), INTERVAL 30 MINUTE)
     ORDER BY id
     LIMIT ${batchSize}
     FOR UPDATE SKIP LOCKED`,
  );

  for (const order of expiredOrders) {
    logger.info(
      { event: 'worker.order_expired', tickId, orderId: order.id, fromStatus: order.status },
      'order expired after 30 minutes unpaid',
    );
    await connection.query(
      "UPDATE orders SET status = 'expired', payment_status = 'failed' WHERE id = ?",
      [order.id],
    );
    await connection.query(
      "UPDATE payments SET status = 'failed', failure_reason = 'Order expired after 30 minutes' WHERE order_id = ? AND status IN ('initiated', 'pending')",
      [order.id],
    );
    await connection.query(
      "UPDATE voucher_redemptions SET status = 'released', released_at = NOW() WHERE order_id = ? AND status = 'reserved'",
      [order.id],
    );
    await connection.query(
      `INSERT INTO order_status_logs (order_id, from_status, to_status, changed_by_role, note)
       VALUES (?, ?, 'expired', 'system', 'Tự động hủy do hết hạn thanh toán (quá 30 phút)')`,
      [order.id, order.status],
    );
  }
  return expiredOrders.length;
}

export async function sweepAutoCompleteDelivering(connection, { batchSize, logger, tickId }) {
  const [deliveringOrders] = await connection.query(
    `SELECT id, order_code, customer_id, restaurant_id, merchant_earning
     FROM orders
     WHERE status = 'delivering'
       AND delivering_at < DATE_SUB(NOW(), INTERVAL 2 HOUR)
     ORDER BY id
     LIMIT ${batchSize}
     FOR UPDATE SKIP LOCKED`,
  );
  for (const order of deliveringOrders) {
    await connection.query(
      "UPDATE orders SET status = 'delivered', delivered_at = NOW(), updated_at = NOW() WHERE id = ?",
      [order.id],
    );
    await connection.query(
      `INSERT INTO order_status_logs (order_id, from_status, to_status, changed_by_role, note)
       VALUES (?, 'delivering', 'delivered', 'system', 'Hệ thống tự động hoàn tất sau 2 giờ đang giao.')`,
      [order.id],
    );
    await creditMerchantForDeliveredOrder(connection, order);
    await connection.query(
      `INSERT INTO notifications (user_id, type, title, body, link_url)
       VALUES (?, 'order_delivered', 'Đơn hàng đã hoàn tất', ?, ?)`,
      [order.customer_id, 'Đơn ' + order.order_code + ' đã được hệ thống tự động hoàn tất sau 2 giờ đang giao.', '/app/track/' + order.order_code],
    );
    logger.info(
      { event: 'worker.order_auto_completed', tickId, orderId: order.id, orderCode: order.order_code },
      'delivering order auto-completed after 2 hours',
    );
  }
  return deliveringOrders.length;
}

export async function sweepCancelUnacceptedPlaced(connection, { batchSize, logger, tickId }) {
  const [stalePlacedOrders] = await connection.query(
    `SELECT o.id, o.order_code, o.customer_id, o.restaurant_id, o.total_amount, o.payment_status, r.owner_user_id AS merchant_user_id
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.status = 'placed'
       AND o.created_at < DATE_SUB(NOW(), INTERVAL 10 MINUTE)
     ORDER BY o.id
     LIMIT ${batchSize}
     FOR UPDATE SKIP LOCKED`,
  );
  let cancelled = 0;
  for (const order of stalePlacedOrders) {
    if (!canAutomaticallyCancelOrder({ paymentStatus: order.payment_status })) {
      continue;
    }
    cancelled += 1;
    logger.info(
      { event: 'worker.order_auto_cancelled', tickId, orderId: order.id, orderCode: order.order_code, reason: 'unaccepted_10m' },
      'placed order auto-cancelled: merchant did not accept within 10 minutes',
    );
    await connection.query(
      "UPDATE orders SET status = 'cancelled', cancelled_by_role = 'system', cancel_reason = 'Tự động hủy do quán không xác nhận sau 10 phút', cancelled_at = NOW() WHERE id = ?",
      [order.id],
    );
    await connection.query(
      "UPDATE voucher_redemptions SET status = 'released', released_at = NOW() WHERE order_id = ? AND status IN ('reserved', 'redeemed')",
      [order.id],
    );
    await connection.query(
      `INSERT INTO order_status_logs (order_id, from_status, to_status, changed_by_role, note)
       VALUES (?, 'placed', 'cancelled', 'system', 'Hệ thống tự động hủy do quán không bấm nhận đơn sau 10 phút.')`,
      [order.id],
    );
    await connection.query(
      `INSERT INTO notifications (user_id, type, title, body, link_url)
       VALUES (?, 'order_cancelled', 'Đơn hàng tự động hủy', ?, '/app/orders')`,
      [order.customer_id, `Đơn hàng #${order.order_code} đã bị hủy do quán không kịp xác nhận. Mã giảm giá (nếu có) đã được hoàn lại.`],
    );
    if (order.merchant_user_id) {
      await connection.query(
        `INSERT INTO notifications (user_id, type, title, body, link_url)
         VALUES (?, 'order_cancelled', 'Đơn hàng bị hủy do quá hạn nhận', ?, '/merchant/orders')`,
        [order.merchant_user_id, `Đơn hàng #${order.order_code} đã bị hủy tự động do quán không bấm nhận trong 10 phút.`],
      );
    }
  }
  return cancelled;
}

export async function sweepCancelStalePreparing(connection, { batchSize, logger, tickId }) {
  const [stalePreparingOrders] = await connection.query(
    `SELECT o.id, o.order_code, o.customer_id, o.restaurant_id, o.total_amount, o.payment_status, r.owner_user_id AS merchant_user_id
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.status IN ('accepted', 'preparing')
       AND o.created_at < DATE_SUB(NOW(), INTERVAL 60 MINUTE)
     ORDER BY o.id
     LIMIT ${batchSize}
     FOR UPDATE SKIP LOCKED`,
  );
  let cancelled = 0;
  for (const order of stalePreparingOrders) {
    if (!canAutomaticallyCancelOrder({ paymentStatus: order.payment_status })) {
      continue;
    }
    cancelled += 1;
    logger.info(
      { event: 'worker.order_auto_cancelled', tickId, orderId: order.id, orderCode: order.order_code, reason: 'stale_preparing_60m' },
      'accepted/preparing order auto-cancelled after 60 minutes',
    );
    await connection.query(
      "UPDATE orders SET status = 'cancelled', cancelled_by_role = 'system', cancel_reason = 'Tự động hủy do quán không hoàn thành chế biến sau 60 phút', cancelled_at = NOW() WHERE id = ?",
      [order.id],
    );
    await connection.query(
      "UPDATE voucher_redemptions SET status = 'released', released_at = NOW() WHERE order_id = ? AND status IN ('reserved', 'redeemed')",
      [order.id],
    );
    await connection.query(
      `INSERT INTO order_status_logs (order_id, from_status, to_status, changed_by_role, note)
       VALUES (?, 'preparing', 'cancelled', 'system', 'Hệ thống tự động hủy do quán không hoàn thành chế biến sau 60 phút.')`,
      [order.id],
    );
    await connection.query(
      `INSERT INTO notifications (user_id, type, title, body, link_url)
       VALUES (?, 'order_cancelled', 'Đơn hàng tự động hủy', ?, '/app/orders')`,
      [order.customer_id, `Đơn hàng #${order.order_code} đã bị hủy do quán chuẩn bị quá lâu (>60 phút). Mã giảm giá (nếu có) đã được hoàn lại.`],
    );
    if (order.merchant_user_id) {
      await connection.query(
        `INSERT INTO notifications (user_id, type, title, body, link_url)
         VALUES (?, 'order_cancelled', 'Đơn hàng bị hủy do quá giờ làm món', ?, '/merchant/orders')`,
        [order.merchant_user_id, `Đơn hàng #${order.order_code} đã bị hủy tự động do quán không bấm xong món trong 60 phút.`],
      );
    }
  }
  return cancelled;
}

export async function sweepCancelOvernight(connection, { batchSize, logger, tickId }) {
  const [staleOvernightOrders] = await connection.query(
    `SELECT o.id, o.order_code, o.status, o.customer_id, o.payment_status
     FROM orders o
     WHERE o.status IN ('accepted', 'preparing', 'ready_for_pickup')
       AND o.created_at < DATE_SUB(NOW(), INTERVAL 12 HOUR)
     ORDER BY o.id
     LIMIT ${batchSize}
     FOR UPDATE SKIP LOCKED`,
  );
  let cancelled = 0;
  for (const order of staleOvernightOrders) {
    if (!canAutomaticallyCancelOrder({ paymentStatus: order.payment_status })) {
      continue;
    }
    cancelled += 1;
    logger.info(
      { event: 'worker.order_auto_cancelled', tickId, orderId: order.id, orderCode: order.order_code, reason: 'overnight_12h', fromStatus: order.status },
      'stale order auto-cancelled after 12 hours',
    );
    await connection.query(
      "UPDATE orders SET status = 'cancelled', cancelled_by_role = 'system', cancel_reason = 'Tự động đóng đơn do quá hạn xử lý trong ngày (quá 12 giờ)', cancelled_at = NOW() WHERE id = ?",
      [order.id],
    );
    await connection.query(
      "UPDATE voucher_redemptions SET status = 'released', released_at = NOW() WHERE order_id = ? AND status IN ('reserved', 'redeemed')",
      [order.id],
    );
    await connection.query(
      `INSERT INTO order_status_logs (order_id, from_status, to_status, changed_by_role, note)
       VALUES (?, ?, 'cancelled', 'system', 'Hệ thống tự động hủy do đơn chưa hoàn tất qua ngày (quá 12 giờ).')`,
      [order.id, order.status],
    );
  }
  return cancelled;
}

/** Sweep order within a tick. Names are stable log/result identifiers. */
export const ORDER_LIFECYCLE_SWEEPS = [
  { name: 'expire_unpaid_orders', run: sweepExpireUnpaidOrders },
  { name: 'auto_complete_delivering', run: sweepAutoCompleteDelivering },
  { name: 'cancel_unaccepted_placed', run: sweepCancelUnacceptedPlaced },
  { name: 'cancel_stale_preparing', run: sweepCancelStalePreparing },
  { name: 'cancel_overnight', run: sweepCancelOvernight },
];

/**
 * Run one tick: acquire the lease, run each order sweep in its OWN
 * transaction, then the refund-reconciliation sweep, then release.
 * A failing sweep rolls back only itself; later sweeps and the refund
 * sweep still run. `shouldStop()` is consulted between sweeps so a
 * graceful stop finishes the in-flight sweep atomically and skips the
 * rest. Throws only when the lease connection itself cannot be obtained
 * (callers in the loop catch and log `worker.tick_failed`).
 */
export async function runWorkerTick({
  pool,
  logger = createWorkerLogger(),
  instanceId = null,
  batchSize = 100,
  refundLimit = 20,
  refundDeadlineMs,
  reconcileDueRefundsFn = defaultReconcileDueRefunds,
  shouldStop = () => false,
  heartbeat = true,
} = {}) {
  const tickId = randomUUID();
  const startedAt = Date.now();
  const result = {
    tickId,
    leased: false,
    durationMs: 0,
    stoppedEarly: false,
    errors: 0,
    sweeps: {},
    refund: { status: 'skipped' },
  };

  logger.info({ event: 'worker.tick_started', tickId, instanceId }, 'worker tick started');

  const leaseConnection = await pool.getConnection();
  let lockName = null;
  try {
    const lease = await tryAcquireWorkerLease(leaseConnection);
    lockName = lease.lockName;
    if (!lease.acquired) {
      logger.warn(
        { event: 'worker.lease_contended', tickId, lockName },
        'worker lease held by another instance; tick skipped',
      );
      result.durationMs = Date.now() - startedAt;
      return result;
    }
    result.leased = true;
    logger.info({ event: 'worker.lease_acquired', tickId, lockName }, 'worker lease acquired');

    if (heartbeat) {
      await recordWorkerHeartbeat(pool, { logger, tickId, status: 'running', instanceId });
    }

    for (const sweep of ORDER_LIFECYCLE_SWEEPS) {
      if (shouldStop()) {
        result.sweeps[sweep.name] = { status: 'skipped' };
        result.stoppedEarly = true;
        continue;
      }
      let connection = null;
      let mustDestroy = false;
      try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        const count = await sweep.run(connection, { batchSize, logger, tickId });
        await connection.commit();
        result.sweeps[sweep.name] = { status: 'ok', count };
        logger.info(
          { event: 'worker.sweep_completed', tickId, sweep: sweep.name, count },
          'worker sweep completed',
        );
      } catch (error) {
        if (connection) {
          try {
            await connection.rollback();
          } catch {
            // Session state is unknown after a failed rollback; never
            // return it to the pool for reuse.
            mustDestroy = true;
          }
        }
        result.errors += 1;
        result.sweeps[sweep.name] = { status: 'failed', error: error?.message ?? String(error) };
        logger.error(
          { event: 'worker.sweep_failed', tickId, sweep: sweep.name, error: error?.message ?? String(error), code: error?.code },
          'worker sweep failed and was rolled back; continuing tick',
        );
      } finally {
        if (connection) {
          if (mustDestroy && typeof connection.destroy === 'function') connection.destroy();
          else connection.release();
        }
      }
    }

    if (shouldStop()) {
      result.stoppedEarly = true;
    } else {
      try {
        const summary = await reconcileDueRefundsFn({
          limit: refundLimit,
          deadlineMs: refundDeadlineMs,
          pool,
          shouldStop,
        });
        result.refund = { status: 'ok', summary };
        if (summary?.stoppedEarly) result.stoppedEarly = true;
        logger.info(
          {
            event: 'worker.refund_reconcile_completed',
            tickId,
            checked: summary?.checked ?? 0,
            succeeded: summary?.succeeded ?? 0,
            failed: summary?.failed ?? 0,
            stillPending: summary?.stillPending ?? 0,
            escalated: summary?.escalated ?? 0,
            errorCount: summary?.errors?.length ?? 0,
            truncated: Boolean(summary?.truncated),
            stoppedEarly: Boolean(summary?.stoppedEarly),
            notConfigured: Boolean(summary?.notConfigured),
          },
          'refund reconciliation sweep completed',
        );
      } catch (error) {
        result.errors += 1;
        result.refund = { status: 'failed', error: error?.message ?? String(error) };
        logger.error(
          { event: 'worker.refund_reconcile_failed', tickId, error: error?.message ?? String(error), code: error?.code },
          'refund reconciliation sweep failed; order sweeps unaffected',
        );
      }
    }

    result.durationMs = Date.now() - startedAt;
    if (heartbeat) {
      const status = result.stoppedEarly
        ? 'stopped_early'
        : result.errors > 0
          ? 'completed_with_errors'
          : 'completed';
      await recordWorkerHeartbeat(pool, { logger, tickId, status, instanceId });
    }
    logger.info(
      { event: 'worker.tick_completed', tickId, durationMs: result.durationMs, errors: result.errors, stoppedEarly: result.stoppedEarly },
      'worker tick completed',
    );
    return result;
  } finally {
    let mustDestroyLease = false;
    if (lockName && result.leased) {
      try {
        await releaseWorkerLease(leaseConnection, lockName);
      } catch (error) {
        // The session may still hold the advisory lock; destroying it
        // frees the lock now instead of parking a locked session in the
        // pool where later ticks would contend with a phantom holder.
        mustDestroyLease = true;
        logger.warn(
          { event: 'worker.lease_release_failed', tickId, lockName, error: error?.message ?? String(error) },
          'worker lease release failed; destroying the lease connection',
        );
      }
    }
    if (mustDestroyLease && typeof leaseConnection.destroy === 'function') {
      leaseConnection.destroy();
    } else {
      leaseConnection.release();
    }
  }
}

/**
 * Loop driver: immediate tick (optional) + interval ticks, never
 * overlapping. `stop()` clears the timer and awaits the in-flight tick;
 * the tick finishes its current sweep transaction and skips the rest.
 */
export function createOrderLifecycleWorker({
  pool,
  logger = createWorkerLogger(),
  instanceId = null,
  intervalMs = 60_000,
  batchSize = 100,
  refundLimit = 20,
  refundDeadlineMs,
  reconcileDueRefundsFn,
  immediate = false,
  unrefInterval = false,
  timers,
} = {}) {
  const scheduleInterval = timers?.setInterval ?? globalThis.setInterval;
  const cancelInterval = timers?.clearInterval ?? globalThis.clearInterval;

  let timer = null;
  let inFlight = null;
  let stopping = false;
  let stopPromise = null;

  function tickNow() {
    if (inFlight) return inFlight;
    if (stopping) {
      return Promise.resolve({ tickId: null, leased: false, skipped: 'stopping', sweeps: {}, refund: { status: 'skipped' }, errors: 0 });
    }
    inFlight = (async () => {
      try {
        return await runWorkerTick({
          pool,
          logger,
          instanceId,
          batchSize,
          refundLimit,
          refundDeadlineMs,
          ...(reconcileDueRefundsFn ? { reconcileDueRefundsFn } : {}),
          shouldStop: () => stopping,
        });
      } catch (error) {
        logger.error(
          { event: 'worker.tick_failed', error: error?.message ?? String(error), code: error?.code },
          'worker tick failed before sweeps ran',
        );
        return { tickId: null, leased: false, fatal: error?.message ?? String(error), sweeps: {}, refund: { status: 'skipped' }, errors: 1 };
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  const handle = {
    start() {
      if (timer !== null || stopPromise) return handle;
      logger.info(
        { event: 'worker.started', intervalMs, batchSize, refundLimit, immediate, instanceId },
        'order-lifecycle worker started',
      );
      if (immediate) void tickNow();
      timer = scheduleInterval(() => {
        void tickNow();
      }, intervalMs);
      if (unrefInterval) timer?.unref?.();
      return handle;
    },
    tickNow,
    stop() {
      if (stopPromise) return stopPromise;
      stopping = true;
      if (timer !== null) {
        cancelInterval(timer);
        timer = null;
      }
      stopPromise = (async () => {
        const pending = inFlight;
        if (pending) {
          logger.info({ event: 'worker.stopping_with_inflight_tick' }, 'worker stopping; awaiting in-flight tick');
          await pending;
        }
        logger.info({ event: 'worker.stopped' }, 'order-lifecycle worker stopped');
      })();
      return stopPromise;
    },
    isRunning() {
      return timer !== null || inFlight !== null;
    },
  };
  return handle;
}

/** Create and start a worker handle (the common entrypoint form). */
export function startOrderLifecycleWorker(options = {}) {
  return createOrderLifecycleWorker(options).start();
}
