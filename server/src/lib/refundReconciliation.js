import pool from '../db/pool.js';
import { logAudit } from './audit.js';
import { buildQueryDrPayload, formatVnpayDate, verifyQueryDrResponse } from './vnpay.js';
import { classifyQueryDrGatewayResult, classifyQueryDrTransportError } from './refundState.js';

// VNPay refund reconciliation (Slice 6, PAND-17).
//
// A refund row stuck in `initiated` means the original refund call's outcome
// is unknown: the gateway may or may not have processed it. Reconciliation
// asks the gateway what happened (QueryDR inquiry) and finalizes the row
// exactly once:
// - signed success -> refund `succeeded`, order cancelled + voucher released
// - signed terminal failure -> refund `failed`, order untouched (a fresh
//   refund attempt may be made cleanly; phase 1 only blocks on
//   initiated/succeeded rows)
// - anything ambiguous (unsigned, transport error, still processing, or a
//   signed response that does not match this refund) -> stays `initiated`,
//   attempts increment, and the next attempt is scheduled with exponential
//   backoff until the attempt cap escalates it to manual handling.
//
// Idempotency: every finalize path re-reads the refund row FOR UPDATE inside
// its transaction and only applies side effects while it is still
// `initiated`. Concurrent reconcilers (admin button vs sweeper) or repeated
// clicks therefore cannot double-refund or double-cancel: the loser sees a
// terminal row and returns `already_terminal` without touching the order.
// The gateway call itself always happens outside any DB transaction/lock,
// matching the two-phase initiation in admin.routes.js.

export const REFUND_RECONCILE_GRACE_MS = 2 * 60 * 1000;
export const REFUND_RECONCILE_BASE_DELAY_MS = 2 * 60 * 1000;
export const REFUND_RECONCILE_MAX_DELAY_MS = 60 * 60 * 1000;
export const MAX_REFUND_RECONCILE_ATTEMPTS = 10;
export const CANCELLABLE_ORDER_STATUSES = ['placed', 'accepted', 'preparing', 'ready_for_pickup'];
export const QUERYDR_CANCEL_REASON = 'Hoàn tiền VNPay đã được xác nhận qua đối soát QueryDR.';

export function reconcileDelayMs(attempts) {
  const n = Math.max(1, Math.floor(Number(attempts) || 1));
  return Math.min(REFUND_RECONCILE_MAX_DELAY_MS, REFUND_RECONCILE_BASE_DELAY_MS * 2 ** (n - 1));
}

export function isReconcileEscalated(attempts) {
  return Number(attempts || 0) >= MAX_REFUND_RECONCILE_ATTEMPTS;
}

/** Next scheduled attempt, or null once escalated to manual handling. */
export function nextReconcileAt(attempts, from = new Date()) {
  if (isReconcileEscalated(attempts)) return null;
  return new Date(from.getTime() + reconcileDelayMs(attempts));
}

export function resolveRefundGatewayConfig(env = process.env) {
  const config = {
    tmnCode: env.VNPAY_TMN_CODE || null,
    secret: env.VNPAY_HASH_SECRET || null,
    apiUrl: env.VNPAY_API_URL || null,
  };
  const missing = Object.entries(config).filter(([, value]) => !value).map(([key]) => key);
  return { config, missing, ready: missing.length === 0 };
}

export function validateManualResolution({ resolution, reason, gatewayTxnId } = {}) {
  if (!['succeeded', 'failed'].includes(resolution)) {
    return { ok: false, error: 'Kết quả xử lý thủ công không hợp lệ.' };
  }
  const cleanReason = String(reason ?? '').trim();
  if (cleanReason.length < 10) {
    return { ok: false, error: 'Lý do xử lý thủ công phải có ít nhất 10 ký tự.' };
  }
  if (cleanReason.length > 500) {
    return { ok: false, error: 'Lý do xử lý thủ công quá dài.' };
  }
  const cleanTxn = String(gatewayTxnId ?? '').trim();
  if (resolution === 'succeeded' && !cleanTxn) {
    return { ok: false, error: 'Mã giao dịch hoàn tiền là bắt buộc khi xác nhận đã hoàn tiền.' };
  }
  if (cleanTxn.length > 120) {
    return { ok: false, error: 'Mã giao dịch hoàn tiền quá dài.' };
  }
  return {
    ok: true,
    value: { resolution, reason: cleanReason, gatewayTxnId: cleanTxn || null },
  };
}

/**
 * A signed QueryDR response only proves THIS refund completed when it echoes
 * the same transaction reference, amount (in xu), and merchant code we asked
 * about. Anything else is ambiguous and must stay `initiated`.
 */
export function isQueryDrResponseConsistent(response, { txnRef, amount, tmnCode }) {
  if (!response || response.vnp_TxnRef !== txnRef) return false;
  if (response.vnp_TmnCode && tmnCode && response.vnp_TmnCode !== tmnCode) return false;
  if (!response.vnp_Amount) return false;
  return String(response.vnp_Amount) === String(Math.round(Number(amount) * 100));
}

/**
 * Cancel side effects shared by admin cancel and confirmed-refund finalize:
 * cancel the order, release the voucher, notify customer + merchant, and
 * audit (only when an admin actor exists; background reconciliation has
 * none, and audit_logs.admin_id is NOT NULL).
 */
export async function applyAdminCancelCore(connection, order, { paymentStatus, actorId = null, cancelReason }) {
  await connection.query(
    "UPDATE orders SET status = 'cancelled', cancelled_by_role = 'admin', cancel_reason = ?, cancelled_at = NOW(), payment_status = ? WHERE id = ?",
    [cancelReason, paymentStatus, order.id],
  );
  await connection.query(
    "UPDATE payments SET status = 'cancelled', failure_reason = 'Order cancelled by admin' WHERE order_id = ? AND status IN ('initiated', 'pending')",
    [order.id],
  );
  await connection.query(
    "UPDATE voucher_redemptions SET status = 'released', released_at = NOW() WHERE order_id = ? AND status IN ('reserved', 'redeemed')",
    [order.id],
  );
  await connection.query(
    "INSERT INTO order_status_logs (order_id, from_status, to_status, changed_by_role, changed_by_user_id, note) VALUES (?, ?, 'cancelled', ?, ?, ?)",
    [order.id, order.status, actorId ? 'admin' : 'system', actorId, cancelReason],
  );
  await connection.query(
    "INSERT INTO notifications (user_id, type, title, body, link_url) VALUES (?, 'order_cancelled', ?, ?, '/app/orders')",
    [
      order.customer_id,
      `Đơn hàng ${order.order_code} đã bị hủy`,
      `Đơn hàng ${order.order_code} đã bị hủy. Lý do: ${cancelReason}`,
    ],
  );
  const [restaurantRows] = await connection.query(
    'SELECT owner_user_id, name FROM restaurants WHERE id = ? LIMIT 1',
    [order.restaurant_id],
  );
  if (restaurantRows[0]?.owner_user_id) {
    await connection.query(
      "INSERT INTO notifications (user_id, type, title, body, link_url) VALUES (?, 'order_cancelled', ?, ?, '/merchant/orders')",
      [
        restaurantRows[0].owner_user_id,
        `Đơn hàng ${order.order_code} đã bị hủy`,
        `Đơn hàng ${order.order_code} đã bị hủy. Lý do: ${cancelReason}`,
      ],
    );
  }
  if (actorId) {
    await logAudit(connection, {
      adminId: actorId,
      action: 'huy_don_hang',
      targetType: 'order',
      targetId: order.id,
      metadata: {
        maDonHang: order.order_code,
        lyDo: cancelReason,
        khachHangId: order.customer_id,
        nhaHangId: order.restaurant_id,
        tongTien: Number(order.total_amount),
      },
    });
  }
}

/**
 * Order-side outcome of a confirmed refund. The caller updates the refund
 * row first (inside the same transaction). Returns how the order ended:
 * 'cancelled' | 'already_cancelled' | 'not_cancellable'. In the latter two
 * the refund truthfully stands, the order keeps its status, only
 * payment_status becomes 'refunded', and no cancel side effects repeat.
 */
export async function applyRefundedOrderOutcome(connection, order, { actorId = null, cancelReason, transactionNo, source } = {}) {
  if (order.status === 'cancelled' || !CANCELLABLE_ORDER_STATUSES.includes(order.status)) {
    await connection.query(
      "UPDATE orders SET payment_status = 'refunded' WHERE id = ?",
      [order.id],
    );
    if (actorId) {
      await logAudit(connection, {
        adminId: actorId,
        action: 'hoan_tien_khi_don_da_xu_ly',
        targetType: 'order',
        targetId: order.id,
        metadata: {
          maDonHang: order.order_code,
          trangThaiDon: order.status,
          maGiaoDichHoanTien: transactionNo || null,
          ...(source && source !== 'refund' ? { nguon: source } : {}),
        },
      });
    }
    return order.status === 'cancelled' ? 'already_cancelled' : 'not_cancellable';
  }
  await applyAdminCancelCore(connection, order, { paymentStatus: 'refunded', actorId, cancelReason });
  return 'cancelled';
}

function minimalRefund(row, extra = {}) {
  return {
    id: row.id,
    status: row.status,
    requestId: row.request_id,
    amount: Number(row.amount),
    ...extra,
  };
}

/**
 * Reconcile one `initiated` refund via a VNPay QueryDR inquiry. Safe to call
 * repeatedly and concurrently: terminal rows return `already_terminal`
 * without a gateway call, and the finalize transaction re-checks status
 * under FOR UPDATE before applying any side effect.
 */
export async function reconcileInitiatedRefund(refundId, {
  actorId = null,
  ipAddress = '127.0.0.1',
  fetchFn = globalThis.fetch,
  config: configOverride,
  pool: db = pool,
  now = new Date(),
} = {}) {
  const { config, missing, ready } = configOverride
    ? { config: configOverride, missing: [], ready: true }
    : resolveRefundGatewayConfig();
  if (!ready) return { outcome: 'not_configured', missing };

  const [[snapshot]] = await db.query(
    `SELECT pr.*, o.order_code, p.gateway_reference, p.gateway_txn_id,
            p.gateway_created_at, p.paid_at, p.created_at AS payment_created_at
     FROM payment_refunds pr
     JOIN orders o ON o.id = pr.order_id
     LEFT JOIN payments p ON p.id = pr.payment_id
     WHERE pr.id = ? LIMIT 1`,
    [refundId],
  );
  if (!snapshot) return { outcome: 'not_found' };
  if (snapshot.status !== 'initiated') {
    return { outcome: 'already_terminal', refund: minimalRefund(snapshot) };
  }

  const txnRef = snapshot.gateway_reference || snapshot.order_code;
  const payload = buildQueryDrPayload({
    secret: config.secret,
    tmnCode: config.tmnCode,
    requestId: `QR-${snapshot.id}-${now.getTime()}`.slice(0, 120),
    txnRef,
    transactionDate: formatVnpayDate(new Date(
      snapshot.gateway_created_at || snapshot.paid_at || snapshot.payment_created_at || snapshot.created_at,
    )),
    ipAddress: String(ipAddress || '127.0.0.1').replace(/^::ffff:/, ''),
    orderInfo: 'Truy van hoan tien ' + txnRef,
    now,
  });

  // No transaction or row lock is held across this call.
  let gatewayResponse = null;
  let outcome;
  try {
    const gatewayResult = await fetchFn(config.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    const rawText = await gatewayResult.text();
    try {
      gatewayResponse = JSON.parse(rawText);
    } catch {
      gatewayResponse = { rawText: rawText.slice(0, 2000) };
    }
    const signatureValid = verifyQueryDrResponse(gatewayResponse, config.secret);
    outcome = classifyQueryDrGatewayResult({
      httpOk: gatewayResult.ok,
      signatureValid,
      response: gatewayResponse,
    });
    // A signed "success" for a different txn/amount proves nothing about
    // this refund; treat it as ambiguous and keep waiting.
    if (outcome.status === 'succeeded' && !isQueryDrResponseConsistent(gatewayResponse, {
      txnRef, amount: snapshot.amount, tmnCode: config.tmnCode,
    })) {
      outcome = {
        status: 'initiated',
        transactionNo: null,
        reason: 'Phản hồi QueryDR không khớp giao dịch hoàn tiền này. Giữ trạng thái chờ đối soát.',
      };
    }
  } catch (error) {
    outcome = classifyQueryDrTransportError(error);
    gatewayResponse = { error: outcome.reason };
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    // Lock order matches refund initiation (order -> refund) to avoid
    // deadlocks against a concurrent admin cancel/reconcile.
    const [[order]] = await connection.query('SELECT * FROM orders WHERE id = ? FOR UPDATE', [snapshot.order_id]);
    const [[refundRow]] = await connection.query(
      'SELECT * FROM payment_refunds WHERE id = ? FOR UPDATE',
      [refundId],
    );
    if (!refundRow || !order) {
      await connection.rollback();
      return { outcome: 'not_found' };
    }
    if (refundRow.status !== 'initiated') {
      await connection.rollback();
      return { outcome: 'already_terminal', refund: minimalRefund(refundRow) };
    }

    const attempts = Number(refundRow.reconcile_attempts || 0) + 1;
    const rawJson = JSON.stringify(gatewayResponse);

    if (outcome.status === 'succeeded') {
      await connection.query(
        `UPDATE payment_refunds
         SET status = 'succeeded', gateway_txn_id = ?, failure_reason = NULL, raw_response = ?,
             completed_at = NOW(), reconcile_attempts = ?, last_reconciled_at = NOW(),
             next_reconcile_at = NULL, reconciled_by_admin_id = COALESCE(?, reconciled_by_admin_id)
         WHERE id = ?`,
        [outcome.transactionNo, rawJson, attempts, actorId, refundId],
      );
      const orderOutcome = await applyRefundedOrderOutcome(connection, order, {
        actorId,
        cancelReason: QUERYDR_CANCEL_REASON,
        transactionNo: outcome.transactionNo,
        source: 'querydr',
      });
      if (actorId) {
        await logAudit(connection, {
          adminId: actorId,
          action: 'doi_soat_hoan_tien_querydr',
          targetType: 'payment_refund',
          targetId: refundId,
          metadata: {
            maDonHang: order.order_code,
            ketQua: 'succeeded',
            maGiaoDichHoanTien: outcome.transactionNo,
            soLanDoiSoat: attempts,
          },
        });
      }
      await connection.commit();
      return {
        outcome: 'succeeded',
        orderOutcome,
        refund: minimalRefund(refundRow, { status: 'succeeded', gatewayTxnId: outcome.transactionNo, reconcileAttempts: attempts }),
      };
    }

    if (outcome.status === 'failed') {
      await connection.query(
        `UPDATE payment_refunds
         SET status = 'failed', failure_reason = ?, raw_response = ?, completed_at = NOW(),
             reconcile_attempts = ?, last_reconciled_at = NOW(), next_reconcile_at = NULL,
             reconciled_by_admin_id = COALESCE(?, reconciled_by_admin_id)
         WHERE id = ?`,
        [outcome.reason.slice(0, 500), rawJson, attempts, actorId, refundId],
      );
      if (actorId) {
        await logAudit(connection, {
          adminId: actorId,
          action: 'doi_soat_hoan_tien_querydr',
          targetType: 'payment_refund',
          targetId: refundId,
          metadata: {
            maDonHang: order.order_code,
            ketQua: 'failed',
            lyDo: outcome.reason.slice(0, 500),
            soLanDoiSoat: attempts,
          },
        });
      }
      await connection.commit();
      return {
        outcome: 'failed',
        reason: outcome.reason,
        refund: minimalRefund(refundRow, { status: 'failed', reconcileAttempts: attempts }),
      };
    }

    const escalated = isReconcileEscalated(attempts);
    const scheduled = nextReconcileAt(attempts, now);
    const failureReason = escalated
      ? `${outcome.reason} Đã đạt số lần đối soát tối đa; cần quản trị viên xử lý thủ công.`
      : outcome.reason;
    // Schedule in SQL (DATE_ADD on NOW()) so the stored wall-clock is always
    // in the database session timezone that the due-sweep compares against.
    await connection.query(
      `UPDATE payment_refunds
       SET failure_reason = ?, raw_response = ?, reconcile_attempts = ?,
           last_reconciled_at = NOW(),
           next_reconcile_at = CASE WHEN ? IS NULL THEN NULL ELSE DATE_ADD(NOW(), INTERVAL ? SECOND) END,
           reconciled_by_admin_id = COALESCE(?, reconciled_by_admin_id)
       WHERE id = ?`,
      [
        failureReason.slice(0, 500), rawJson, attempts,
        scheduled ? Math.round(reconcileDelayMs(attempts) / 1000) : null,
        scheduled ? Math.round(reconcileDelayMs(attempts) / 1000) : 0,
        actorId, refundId,
      ],
    );
    if (actorId && escalated) {
      await logAudit(connection, {
        adminId: actorId,
        action: 'hoan_tien_can_can_thiep_thu_cong',
        targetType: 'payment_refund',
        targetId: refundId,
        metadata: { maDonHang: order.order_code, soLanDoiSoat: attempts, lyDo: failureReason.slice(0, 500) },
      });
    }
    await connection.commit();
    return {
      outcome: 'still_pending',
      escalated,
      reason: outcome.reason,
      refund: minimalRefund(refundRow, {
        status: 'initiated',
        reconcileAttempts: attempts,
        nextReconcileAt: scheduled ? scheduled.toISOString() : null,
        escalated,
      }),
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Manual admin resolution for a refund the gateway inquiry could not settle
 * (e.g. gateway data expired). Input must already pass
 * validateManualResolution; the mandatory reason and gateway reference are
 * persisted on the refund row (`reconcile_note`) and in `audit_logs`.
 * Terminal rows are rejected (`already_terminal`) so a resolved refund can
 * never be resolved again with different side effects.
 */
export async function manualResolveRefund(refundId, { resolution, reason, gatewayTxnId, actorId }, { pool: db = pool } = {}) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [[refundProbe]] = await connection.query(
      'SELECT order_id FROM payment_refunds WHERE id = ? LIMIT 1',
      [refundId],
    );
    if (!refundProbe) {
      await connection.rollback();
      return { outcome: 'not_found' };
    }
    // Same lock order as initiation/reconciliation: order -> refund.
    const [[order]] = await connection.query('SELECT * FROM orders WHERE id = ? FOR UPDATE', [refundProbe.order_id]);
    const [[refundRow]] = await connection.query(
      'SELECT * FROM payment_refunds WHERE id = ? FOR UPDATE',
      [refundId],
    );
    if (!refundRow || !order) {
      await connection.rollback();
      return { outcome: 'not_found' };
    }
    if (refundRow.status !== 'initiated') {
      await connection.rollback();
      return { outcome: 'already_terminal', refund: minimalRefund(refundRow) };
    }

    const rawJson = JSON.stringify({
      manual: true,
      resolution,
      gatewayTransactionNo: gatewayTxnId || null,
      resolvedByAdminId: actorId,
    });
    const auditMetadata = {
      maDonHang: order.order_code,
      ketQua: resolution,
      lyDo: reason,
      maGiaoDichHoanTien: gatewayTxnId || null,
      maYeuCauHoanTien: refundRow.request_id,
    };

    if (resolution === 'failed') {
      await connection.query(
        `UPDATE payment_refunds
         SET status = 'failed', failure_reason = ?, raw_response = ?, completed_at = NOW(),
             last_reconciled_at = NOW(), next_reconcile_at = NULL,
             reconciled_by_admin_id = ?, reconcile_note = ?
         WHERE id = ?`,
        [reason.slice(0, 500), rawJson, actorId, reason.slice(0, 500), refundId],
      );
      await logAudit(connection, {
        adminId: actorId,
        action: 'doi_soat_hoan_tien_thu_cong',
        targetType: 'payment_refund',
        targetId: refundId,
        metadata: auditMetadata,
      });
      await connection.commit();
      return {
        outcome: 'failed',
        refund: minimalRefund(refundRow, { status: 'failed', gatewayTxnId: gatewayTxnId || null }),
      };
    }

    await connection.query(
      `UPDATE payment_refunds
       SET status = 'succeeded', gateway_txn_id = ?, failure_reason = NULL, raw_response = ?,
           completed_at = NOW(), last_reconciled_at = NOW(), next_reconcile_at = NULL,
           reconciled_by_admin_id = ?, reconcile_note = ?
       WHERE id = ?`,
      [gatewayTxnId, rawJson, actorId, reason.slice(0, 500), refundId],
    );
    const orderOutcome = await applyRefundedOrderOutcome(connection, order, {
      actorId,
      cancelReason: reason,
      transactionNo: gatewayTxnId,
      source: 'manual',
    });
    await logAudit(connection, {
      adminId: actorId,
      action: 'doi_soat_hoan_tien_thu_cong',
      targetType: 'payment_refund',
      targetId: refundId,
      metadata: auditMetadata,
    });
    await connection.commit();
    return {
      outcome: 'succeeded',
      orderOutcome,
      refund: minimalRefund(refundRow, { status: 'succeeded', gatewayTxnId }),
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Sweep due refunds for the background worker (Slice 8 runtime, callable
 * from tests and the admin surface now). Due means: scheduled time reached,
 * or never scheduled but older than the grace window (process died between
 * initiation phase 1 and phase 2), and below the attempt cap. Escalated
 * rows are left for manual handling. One failing refund never stops the
 * rest of the batch.
 */
export async function reconcileDueRefunds({ limit = 20, fetchFn = globalThis.fetch, config, pool: db = pool, now = new Date() } = {}) {
  const summary = { checked: 0, succeeded: 0, failed: 0, stillPending: 0, escalated: 0, errors: [] };
  const { ready, missing } = config ? { ready: true, missing: [] } : resolveRefundGatewayConfig();
  if (!ready) return { ...summary, notConfigured: true, missing };

  const safeLimit = Math.min(100, Math.max(1, Math.floor(Number(limit) || 20)));
  const [rows] = await db.query(
    `SELECT id FROM payment_refunds
     WHERE status = 'initiated' AND reconcile_attempts < ?
       AND ((next_reconcile_at IS NOT NULL AND next_reconcile_at <= NOW())
            OR (next_reconcile_at IS NULL AND created_at <= DATE_SUB(NOW(), INTERVAL 2 MINUTE)))
     ORDER BY COALESCE(next_reconcile_at, created_at) ASC
     LIMIT ?`,
    [MAX_REFUND_RECONCILE_ATTEMPTS, safeLimit],
  );

  for (const row of rows) {
    summary.checked += 1;
    try {
      const result = await reconcileInitiatedRefund(row.id, {
        fetchFn, config, pool: db, now,
      });
      if (result.outcome === 'succeeded') summary.succeeded += 1;
      else if (result.outcome === 'failed') summary.failed += 1;
      else if (result.outcome === 'still_pending') {
        summary.stillPending += 1;
        if (result.escalated) summary.escalated += 1;
      }
    } catch (error) {
      summary.errors.push({ refundId: row.id, error: error?.message || String(error) });
    }
  }
  return summary;
}
