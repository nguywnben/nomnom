const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDateString(value) {
  if (typeof value !== 'string') return false;
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

export function resolveCustomDateRange(fromDate, toDate) {
  const from = typeof fromDate === 'string' ? fromDate.trim() : '';
  const to = typeof toDate === 'string' ? toDate.trim() : '';
  if (!isValidDateString(from) || !isValidDateString(to)) {
    return { ok: false, error: 'Khoảng ngày tùy chọn không hợp lệ. Vui lòng dùng định dạng YYYY-MM-DD.' };
  }
  if (from > to) {
    return { ok: false, error: 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.' };
  }
  return {
    ok: true,
    fromDate: from,
    toDate: to,
    startDateTime: `${from} 00:00:00`,
    endDateTime: `${to} 23:59:59`,
  };
}

export function resolveFinancialRange(query = {}) {
  const { range: raw, fromDate, toDate } = query;
  const hasFrom = typeof fromDate === 'string' && fromDate.trim() !== '';
  const hasTo = typeof toDate === 'string' && toDate.trim() !== '';
  if (hasFrom || hasTo) {
    const custom = resolveCustomDateRange(fromDate, toDate);
    if (!custom.ok) return { ok: false, error: custom.error };
    return {
      ok: true,
      range: 'custom',
      where: 'o.delivered_at >= ? AND o.delivered_at <= ?',
      refundWhere: 'completed_at >= ? AND completed_at <= ?',
      params: [custom.startDateTime, custom.endDateTime],
      refundParams: [custom.startDateTime, custom.endDateTime],
      fromDate: custom.fromDate,
      toDate: custom.toDate,
    };
  }
  if (raw === 'today') return { ok: true, range: 'today', where: 'o.delivered_at >= CURDATE()', refundWhere: 'completed_at >= CURDATE()', params: [], refundParams: [] };
  if (raw === 'week' || raw === '7d') return { ok: true, range: 'week', where: 'o.delivered_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)', refundWhere: 'completed_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)', params: [], refundParams: [] };
  if (raw === 'quarter' || raw === '90d') return { ok: true, range: 'quarter', where: 'o.delivered_at >= DATE_SUB(CURDATE(), INTERVAL 89 DAY)', refundWhere: 'completed_at >= DATE_SUB(CURDATE(), INTERVAL 89 DAY)', params: [], refundParams: [] };
  if (raw === 'all') return { ok: true, range: 'all', where: '1 = 1', refundWhere: '1 = 1', params: [], refundParams: [] };
  return { ok: true, range: 'month', where: 'o.delivered_at >= DATE_SUB(CURDATE(), INTERVAL 29 DAY)', refundWhere: 'completed_at >= DATE_SUB(CURDATE(), INTERVAL 29 DAY)', params: [], refundParams: [] };
}
