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
 * - signed `00`/`00`: the gateway confirms the refund completed -> succeeded.
 * - signed `00`/`01`: the gateway is still processing -> stays initiated.
 * - signed terminal rejection (status `02`, or a non-`00` response code):
 *   the gateway definitively did not complete the refund -> failed, and a
 *   fresh refund attempt may be made cleanly.
 * Anything unverifiable (bad HTTP, bad signature) stays initiated: the
 * gateway may have processed the refund, so failing it could double-refund.
 */
export function classifyQueryDrGatewayResult({ httpOk, signatureValid, response = {} }) {
  if (!httpOk || !signatureValid) {
    return pending(
      'Chưa thể xác minh kết quả truy vấn VNPay. Giữ trạng thái chờ đối soát để tránh hoàn tiền hai lần.',
    );
  }

  if (response.vnp_ResponseCode === '00' && response.vnp_TransactionStatus === '00') {
    return {
      status: 'succeeded',
      transactionNo: response.vnp_TransactionNo || null,
      reason: null,
    };
  }

  if (response.vnp_ResponseCode === '00' && response.vnp_TransactionStatus === '01') {
    return pending('Giao dịch hoàn tiền đang được cổng VNPay xử lý, chưa hoàn tất.');
  }

  return {
    status: 'failed',
    transactionNo: null,
    reason: String(
      response.vnp_Message
      || response.vnp_ResponseCode
      || 'Cổng VNPay xác nhận giao dịch hoàn tiền không thành công.',
    ),
  };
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
