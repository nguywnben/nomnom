function pending(reason) {
  return { status: 'initiated', transactionNo: null, reason };
}

export function classifyRefundGatewayResult({ httpOk, signatureValid, response = {} }) {
  if (!httpOk || !signatureValid) {
    return pending(
      'Chưa thể xác minh kết quả hoàn tiền. Giữ trạng thái chờ đối soát để tránh hoàn tiền hai lần.',
    );
  }

  if (response.vnp_ResponseCode === '00' && response.vnp_TransactionStatus === '00') {
    return {
      status: 'succeeded',
      transactionNo: response.vnp_TransactionNo || null,
      reason: null,
    };
  }

  return {
    status: 'failed',
    transactionNo: null,
    reason: String(
      response.vnp_Message
      || response.vnp_ResponseCode
      || 'Cổng VNPay từ chối yêu cầu hoàn tiền.',
    ),
  };
}

/**
 * Classify a signed VNPay QueryDR inquiry about a refund stuck in `initiated`.
 * Only three outcomes are safe:
 * - signed `00`/`00` with refund transaction type `'02'`: the gateway
 *   confirms the refund completed -> succeeded.
 * - signed `00`/`01`: the gateway is still processing -> stays initiated.
 * - signed `00`/`02`: the gateway confirms this transaction failed ->
 *   failed, and a fresh refund attempt may be made cleanly.
 * Everything else stays initiated. In particular a non-`00`
 * `vnp_ResponseCode` describes the *inquiry*, not the refund transaction: it
 * never proves the refund failed, so terminalizing it as `failed` would let
 * initiation phase 1 retry a refund the gateway may already have completed
 * (double refund). The caller must additionally pass the consistency check
 * (matching txn ref/amount/merchant/command) before either terminal outcome
 * is committed.
 */
export function classifyQueryDrGatewayResult({ httpOk, signatureValid, response = {} }) {
  if (!httpOk || !signatureValid) {
    return pending(
      'Chưa thể xác minh kết quả truy vấn VNPay. Giữ trạng thái chờ đối soát để tránh hoàn tiền hai lần.',
    );
  }

  if (response.vnp_ResponseCode === '00' && response.vnp_TransactionStatus === '00') {
    // QueryDR is asked about the original payment reference, so a `00`
    // answer could describe the payment itself. Only a refund-type
    // transaction (`vnp_TransactionType: '02'`, the same value refund
    // requests carry — see buildRefundPayload) confirms the REFUND
    // completed. Any other/absent type fails closed to initiated.
    if (response.vnp_TransactionType !== '02') {
      return pending(
        'Phản hồi QueryDR không xác nhận đây là giao dịch hoàn tiền. Giữ trạng thái chờ đối soát để tránh hủy đơn nhầm.',
      );
    }
    return {
      status: 'succeeded',
      transactionNo: response.vnp_TransactionNo || null,
      reason: null,
    };
  }

  if (response.vnp_ResponseCode === '00' && response.vnp_TransactionStatus === '01') {
    return pending('Giao dịch hoàn tiền đang được cổng VNPay xử lý, chưa hoàn tất.');
  }

  if (response.vnp_ResponseCode === '00' && response.vnp_TransactionStatus === '02') {
    return {
      status: 'failed',
      transactionNo: null,
      reason: String(
        response.vnp_Message
        || 'Cổng VNPay xác nhận giao dịch hoàn tiền không thành công.',
      ),
    };
  }

  return pending(
    `Phản hồi truy vấn VNPay chưa xác định được kết quả hoàn tiền (mã ${response.vnp_ResponseCode || '?'}). Giữ trạng thái chờ đối soát để tránh hoàn tiền hai lần.`,
  );
}

export function classifyQueryDrTransportError(error) {
  const detail = error?.name === 'TimeoutError'
    ? 'Cổng VNPay hết thời gian phản hồi khi truy vấn.'
    : 'Không thể kết nối chắc chắn tới cổng VNPay khi truy vấn.';
  return pending(`${detail} Yêu cầu cần được đối soát lại sau.`);
}

export function classifyRefundTransportError(error) {
  const detail = error?.name === 'TimeoutError'
    ? 'Cổng VNPay hết thời gian phản hồi.'
    : 'Không thể kết nối chắc chắn tới cổng VNPay.';
  return pending(`${detail} Yêu cầu cần được đối soát trước khi thử lại.`);
}
