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
 * A signed QueryDR response only proves something about THIS refund when it
 * is a `querydr` answer echoing the same merchant code, transaction
 * reference, and amount (in xu) we asked about. Applied to BOTH terminal
 * outcomes: a mismatched "failed" is not proof this refund failed (it may
 * be about another transaction), and terminalizing it would invite a
 * double-refunding retry. Anything inconsistent stays `initiated`.
 * Success additionally requires a gateway transaction number.
 */
export function isQueryDrResponseConsistent(response, { txnRef, amount, tmnCode, requireTransactionNo = false } = {}) {
  if (!response) return false;
  if (response.vnp_Command !== 'querydr') return false;
  // Both terminal outcomes require a refund-type transaction: the inquiry
  // is asked by payment reference, so a payment-type ('01') echo — success
  // or failure — says nothing definitive about the refund. The field is
  // inside the signed response, so a genuine refund answer carries '02';
  // anything else (absent included) fails closed to initiated/manual.
  if (response.vnp_TransactionType !== '02') return false;
  if (!response.vnp_TmnCode || !tmnCode || response.vnp_TmnCode !== tmnCode) return false;
  if (response.vnp_TxnRef !== txnRef) return false;
  if (!response.vnp_Amount) return false;
  if (String(response.vnp_Amount) !== String(Math.round(Number(amount) * 100))) return false;
  if (requireTransactionNo && !response.vnp_TransactionNo) return false;
  return true;
}

/** Minimum gap between manual (admin-clicked) QueryDR attempts per refund. */
export const MIN_MANUAL_RECONCILE_INTERVAL_MS = 15 * 1000;

async function findSucceededRefundWithGatewayTxn(connection, gatewayTxnId, excludeRefundId) {
  if (!gatewayTxnId) return null;
  const [[row]] = await connection.query(
    "SELECT id FROM payment_refunds WHERE gateway_txn_id = ? AND status = 'succeeded' AND id <> ? LIMIT 1",
    [gatewayTxnId, excludeRefundId],
  );
  return row ?? null;
}

/**
 * Cancel side effects shared by admin cancel and confirmed-refund finalize:
 * cancel the order, release the voucher, notify customer + merchant, and
 * audit. Background reconciliation has no admin actor, so its audit rows
 * carry a NULL admin_id (system actor; migration 20261213) instead of
 * skipping the trail entirely.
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
      actorId
        ? `Đơn hàng ${order.order_code} đã bị quản trị viên hủy. Lý do: ${cancelReason}`
        : `Đơn hàng ${order.order_code} đã bị hủy. Lý do: ${cancelReason}`,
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
      nguon: actorId ? 'admin' : 'system',
    },
  });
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
    await logAudit(connection, {
      adminId: actorId,
      action: 'hoan_tien_khi_don_da_xu_ly',
      targetType: 'order',
      targetId: order.id,
      metadata: {
        maDonHang: order.order_code,
        trangThaiDon: order.status,
        maGiaoDichHoanTien: transactionNo || null,
        nguon: source && source !== 'refund' ? source : (actorId ? 'admin' : 'system'),
      },
    });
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
    `SELECT pr.*, TIMESTAMPDIFF(SECOND, pr.last_reconciled_at, NOW()) AS seconds_since_reconcile,
            TIMESTAMPDIFF(SECOND, NOW(), pr.next_reconcile_at) AS seconds_until_next,
            o.order_code, p.gateway_reference, p.gateway_txn_id,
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

  // Manual (admin-clicked) attempts are throttled and capped: the due
  // sweeper query enforces schedule/bounds for background runs, but an
  // admin click must not hammer the gateway every click or burn past the
  // escalation cap. Escalated refunds are for manual resolution only.
  if (actorId) {
    if (isReconcileEscalated(snapshot.reconcile_attempts)) {
      return {
        outcome: 'escalated',
        refund: minimalRefund(snapshot, {
          reconcileAttempts: Number(snapshot.reconcile_attempts || 0),
          escalated: true,
        }),
      };
    }
    if (snapshot.last_reconciled_at) {
      // Elapsed is computed in SQL (TIMESTAMPDIFF against NOW()) so both
      // clocks are the database session's; comparing a DB wall-clock value
      // to the Node process clock breaks under differing timezones.
      const elapsedSeconds = snapshot.seconds_since_reconcile !== null
        && snapshot.seconds_since_reconcile !== undefined
        ? Number(snapshot.seconds_since_reconcile)
        : Math.floor((now.getTime() - new Date(snapshot.last_reconciled_at).getTime()) / 1000);
      const minIntervalSeconds = MIN_MANUAL_RECONCILE_INTERVAL_MS / 1000;
      if (elapsedSeconds < minIntervalSeconds) {
        return {
          outcome: 'throttled',
          retryAfterSeconds: Math.max(1, Math.ceil(minIntervalSeconds - elapsedSeconds)),
          refund: minimalRefund(snapshot, {
            reconcileAttempts: Number(snapshot.reconcile_attempts || 0),
          }),
        };
      }
    }
    // Respect the scheduled backoff too: while next_reconcile_at is in the
    // future (SQL TIMESTAMPDIFF, same clock reasoning as above), manual
    // clicks report the scheduled retry time instead of calling early.
    // Escalated rows have a NULL schedule and are refused above; manual
    // resolution remains their escape hatch.
    if (snapshot.next_reconcile_at && snapshot.seconds_until_next !== null
      && snapshot.seconds_until_next !== undefined && Number(snapshot.seconds_until_next) > 0) {
      return {
        outcome: 'throttled',
        retryAfterSeconds: Math.ceil(Number(snapshot.seconds_until_next)),
        refund: minimalRefund(snapshot, {
          reconcileAttempts: Number(snapshot.reconcile_attempts || 0),
        }),
      };
    }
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
    // A signed terminal answer about a different txn/amount/merchant proves
    // nothing about this refund — success OR failure. Downgrade both to
    // ambiguous so a mismatched "failed" can never invite a double-refunding
    // retry. Success additionally requires a gateway transaction number.
    if ((outcome.status === 'succeeded' || outcome.status === 'failed') && !isQueryDrResponseConsistent(gatewayResponse, {
      txnRef,
      amount: snapshot.amount,
      tmnCode: config.tmnCode,
      requireTransactionNo: outcome.status === 'succeeded',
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
      const duplicate = await findSucceededRefundWithGatewayTxn(connection, outcome.transactionNo, refundId);
      if (duplicate) {
        outcome = {
          status: 'initiated',
          transactionNo: null,
          reason: 'Mã giao dịch hoàn tiền mà cổng trả về đã thuộc về một yêu cầu hoàn tiền khác. Giữ trạng thái chờ đối soát.',
        };
      }
    }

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
          nguon: actorId ? 'admin' : 'system',
        },
      });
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
          nguon: actorId ? 'admin' : 'system',
        },
      });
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
    if (escalated) {
      await logAudit(connection, {
        adminId: actorId,
        action: 'hoan_tien_can_can_thiep_thu_cong',
        targetType: 'payment_refund',
        targetId: refundId,
        metadata: {
          maDonHang: order.order_code,
          soLanDoiSoat: attempts,
          lyDo: failureReason.slice(0, 500),
          nguon: actorId ? 'admin' : 'system',
        },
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

    const duplicate = await findSucceededRefundWithGatewayTxn(connection, gatewayTxnId, refundId);
    if (duplicate) {
      await connection.rollback();
      return {
        outcome: 'duplicate_gateway_txn',
        conflictingRefundId: duplicate.id,
        refund: minimalRefund(refundRow),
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
 * rest of the batch. `shouldStop` (worker graceful shutdown) prevents
 * starting new attempts; the in-flight attempt always finishes.
 */
export async function reconcileDueRefunds({ limit = 20, deadlineMs, fetchFn = globalThis.fetch, config, pool: db = pool, now = new Date(), shouldStop } = {}) {
  const summary = { checked: 0, succeeded: 0, failed: 0, stillPending: 0, escalated: 0, errors: [], truncated: false, stoppedEarly: false };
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

  // Optional wall-clock budget for worker ticks: stop STARTING new refunds
  // once the budget is spent (an in-flight attempt always finishes and
  // finalizes atomically). Bounded batch + per-call HTTP timeout already
  // cap the worst case; this keeps a tick from overrunning its schedule.
  // Elapsed is measured from sweep start with `>=`, so a zero budget
  // truncates deterministically instead of depending on the wall clock
  // advancing a full millisecond before the first check (CI flake).
  const budgetMs = deadlineMs === undefined || deadlineMs === null
    ? null
    : Math.max(0, Number(deadlineMs) || 0);
  const startedAtMs = Date.now();
  for (const row of rows) {
    // Graceful worker shutdown (Slice 8 review): never START a new
    // attempt once stopping. An attempt already in flight finishes (or
    // hits its HTTP timeout) and finalizes atomically; the rest wait
    // for the next tick. This bounds shutdown to one in-flight attempt.
    if (shouldStop?.()) {
      summary.stoppedEarly = true;
      summary.truncated = true;
      break;
    }
    if (budgetMs !== null && Date.now() - startedAtMs >= budgetMs) {
      summary.truncated = true;
      break;
    }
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
