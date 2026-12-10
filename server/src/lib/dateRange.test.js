import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isValidDateString,
  resolveCustomDateRange,
  resolveFinancialRange,
} from './dateRange.js';

test('isValidDateString accepts real YYYY-MM-DD calendar dates only', () => {
  assert.equal(isValidDateString('2026-08-31'), true);
  assert.equal(isValidDateString('2024-02-29'), true);
  assert.equal(isValidDateString('2026-02-29'), false);
  assert.equal(isValidDateString('2026-02-30'), false);
  assert.equal(isValidDateString('2026-13-01'), false);
  assert.equal(isValidDateString('2026-00-10'), false);
  assert.equal(isValidDateString('2026-04-31'), false);
});

test('isValidDateString rejects injection payloads and malformed shapes', () => {
  assert.equal(isValidDateString("2026-01-01' OR '1'='1"), false);
  assert.equal(isValidDateString("2026-01-01' OR 1=1 --"), false);
  assert.equal(isValidDateString('2026-01-01; DROP TABLE orders'), false);
  assert.equal(isValidDateString('2026/01/01'), false);
  assert.equal(isValidDateString('2026-1-1'), false);
  assert.equal(isValidDateString('2026-01-01T00:00:00'), false);
  assert.equal(isValidDateString(' 2026-01-01'), false);
  assert.equal(isValidDateString(''), false);
  assert.equal(isValidDateString(null), false);
  assert.equal(isValidDateString(undefined), false);
});

test('resolveCustomDateRange builds parameterized datetime bounds for valid input', () => {
  const result = resolveCustomDateRange('2026-01-01', '2026-01-31');
  assert.equal(result.ok, true);
  assert.equal(result.startDateTime, '2026-01-01 00:00:00');
  assert.equal(result.endDateTime, '2026-01-31 23:59:59');
});

test('resolveCustomDateRange rejects malformed or inverted ranges', () => {
  assert.equal(resolveCustomDateRange("2026-01-01' OR '1'='1", '2026-01-31').ok, false);
  assert.equal(resolveCustomDateRange('2026-01-01', 'not-a-date').ok, false);
  assert.equal(resolveCustomDateRange('2026-01-31', '2026-01-01').ok, false);
  assert.equal(resolveCustomDateRange('2026-01-01', '').ok, false);
  assert.equal(resolveCustomDateRange('', '2026-01-31').ok, false);
});

test('resolveFinancialRange custom range uses placeholders with no SQL interpolation', () => {
  const result = resolveFinancialRange({ fromDate: '2026-01-01', toDate: '2026-01-31' });
  assert.equal(result.ok, true);
  assert.equal(result.range, 'custom');
  assert.match(result.where, /\?/);
  assert.match(result.refundWhere, /\?/);
  assert.equal(result.where.includes('2026'), false);
  assert.equal(result.refundWhere.includes('2026'), false);
  assert.deepEqual(result.params, ['2026-01-01 00:00:00', '2026-01-31 23:59:59']);
  assert.deepEqual(result.refundParams, ['2026-01-01 00:00:00', '2026-01-31 23:59:59']);
});

test('resolveFinancialRange rejects injected or incomplete custom dates', () => {
  assert.equal(
    resolveFinancialRange({ fromDate: "2026-01-01' OR '1'='1", toDate: '2026-01-31' }).ok,
    false,
  );
  assert.equal(resolveFinancialRange({ fromDate: '2026-01-01' }).ok, false);
  assert.equal(resolveFinancialRange({ toDate: '2026-01-31' }).ok, false);
});

test('resolveFinancialRange keeps preset ranges parameter-free', () => {
  const week = resolveFinancialRange({ range: 'week' });
  assert.equal(week.ok, true);
  assert.equal(week.range, 'week');
  assert.deepEqual(week.params, []);
  assert.deepEqual(week.refundParams, []);

  const fallback = resolveFinancialRange({});
  assert.equal(fallback.ok, true);
  assert.equal(fallback.range, 'month');
  assert.deepEqual(fallback.params, []);
});
