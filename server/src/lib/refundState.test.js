import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyQueryDrGatewayResult, classifyRefundGatewayResult, classifyRefundTransportError } from './refundState.js';

test('confirmed signed VNPay success completes the refund', () => {
  assert.deepEqual(classifyRefundGatewayResult({
    httpOk: true,
    signatureValid: true,
    response: {
      vnp_ResponseCode: '00',
      vnp_TransactionStatus: '00',
      vnp_TransactionNo: '14000001',
    },
  }), {
    status: 'succeeded',
    transactionNo: '14000001',
    reason: null,
  });
});

test('signed VNPay rejection is a terminal failure that may be retried', () => {
  const result = classifyRefundGatewayResult({
    httpOk: true,
    signatureValid: true,
    response: { vnp_ResponseCode: '91', vnp_Message: 'Transaction not found' },
  });

  assert.equal(result.status, 'failed');
  assert.match(result.reason, /Transaction not found/);
});

test('invalid or unverifiable gateway response remains pending to prevent a double refund', () => {
  const result = classifyRefundGatewayResult({
    httpOk: true,
    signatureValid: false,
    response: { vnp_ResponseCode: '00', vnp_TransactionStatus: '00' },
  });

  assert.equal(result.status, 'initiated');
  assert.match(result.reason, /xác minh/);
});

test('timeout remains pending because the gateway may have processed the request', () => {
  const error = new Error('request timed out');
  error.name = 'TimeoutError';

  const result = classifyRefundTransportError(error);
  assert.equal(result.status, 'initiated');
  assert.match(result.reason, /đối soát/);
});

test('QueryDR signed success confirms the refund completed', () => {
  assert.deepEqual(classifyQueryDrGatewayResult({
    httpOk: true,
    signatureValid: true,
    response: { vnp_ResponseCode: '00', vnp_TransactionStatus: '00', vnp_TransactionType: '02', vnp_TransactionNo: '14000002' },
  }), { status: 'succeeded', transactionNo: '14000002', reason: null });
});

test('QueryDR signed pending status stays initiated for a later retry', () => {
  const result = classifyQueryDrGatewayResult({
    httpOk: true,
    signatureValid: true,
    response: { vnp_ResponseCode: '00', vnp_TransactionStatus: '01' },
  });
  assert.equal(result.status, 'initiated');
  assert.match(result.reason, /xử lý|chưa hoàn tất/i);
});

test('QueryDR signed terminal failure is failed so the refund may be retried', () => {
  const result = classifyQueryDrGatewayResult({
    httpOk: true,
    signatureValid: true,
    response: { vnp_ResponseCode: '00', vnp_TransactionStatus: '02', vnp_Message: 'Refund failed' },
  });
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /Refund failed/);
});

test('QueryDR unverifiable response stays initiated to avoid a double refund', () => {
  const result = classifyQueryDrGatewayResult({
    httpOk: true,
    signatureValid: false,
    response: { vnp_ResponseCode: '00', vnp_TransactionStatus: '00' },
  });
  assert.equal(result.status, 'initiated');
  assert.match(result.reason, /xác minh/);
});

test('QueryDR inquiry error codes stay initiated (they describe the inquiry, not the refund)', () => {
  for (const response of [
    { vnp_ResponseCode: '99', vnp_TransactionStatus: '00' },
    { vnp_ResponseCode: '91', vnp_TransactionStatus: '02', vnp_Message: 'Transaction not found' },
    { vnp_ResponseCode: '00', vnp_TransactionStatus: '99' },
    { vnp_ResponseCode: '97', vnp_TransactionStatus: '02' },
  ]) {
    const result = classifyQueryDrGatewayResult({
      httpOk: true,
      signatureValid: true,
      response,
    });
    assert.equal(result.status, 'initiated', `response ${JSON.stringify(response)} must not terminalize`);
  }
});

test('QueryDR success requires refund transaction type 02 (payment-type echoes stay initiated)', () => {
  for (const response of [
    { vnp_ResponseCode: '00', vnp_TransactionStatus: '00', vnp_TransactionType: '01', vnp_TransactionNo: '14000003' },
    { vnp_ResponseCode: '00', vnp_TransactionStatus: '00', vnp_TransactionNo: '14000003' },
  ]) {
    const result = classifyQueryDrGatewayResult({
      httpOk: true,
      signatureValid: true,
      response,
    });
    assert.equal(result.status, 'initiated');
  }
});

test('QueryDR inquiry codes 08/09 and unknown status 04 stay initiated', () => {
  for (const response of [
    { vnp_ResponseCode: '08', vnp_TransactionStatus: '00' },
    { vnp_ResponseCode: '09', vnp_TransactionStatus: '02' },
    { vnp_ResponseCode: '00', vnp_TransactionStatus: '04' },
  ]) {
    const result = classifyQueryDrGatewayResult({
      httpOk: true,
      signatureValid: true,
      response,
    });
    assert.equal(result.status, 'initiated', `response ${JSON.stringify(response)} must not terminalize`);
  }
});
