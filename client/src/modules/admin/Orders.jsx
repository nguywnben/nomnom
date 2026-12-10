import { useCallback, useEffect, useState } from 'react';
import Badge from '../../components/Badge.jsx';
import Button from '../../components/Button.jsx';
import Card from '../../components/Card.jsx';
import Input, { Select } from '../../components/Input.jsx';
import EmptyState from '../../components/EmptyState.jsx';
import Icon from '../../components/Icon.jsx';
import Modal from '../../components/Modal.jsx';
import Pagination from '../../components/Pagination.jsx';
import Tabs from '../../components/Tabs.jsx';
import TableSkeleton from '../../components/TableSkeleton.jsx';
import { formatVnd } from '../../lib/formatVnd.js';
import { downloadCsv } from '../../lib/csv.js';
import { shouldShowInitialLoader } from '../../lib/contentTabs.js';
import { useApp } from '../../context/AppContext.jsx';
import {
  fetchAdminOrderDetail,
  fetchAdminOrders,
  cancelAdminOrder,
  updateAdminOrderShippingStatus,
  fetchAdminRefunds,
  reconcileAdminRefund,
  resolveAdminRefund,
} from '../../lib/api.js';

const now = new Date();
const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

const calcDateStr = (daysAgo) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const minDateStr = calcDateStr(90);

const ORDER_STATUS = {
  pending_payment: { label: 'Chờ thanh toán', tone: 'warning' },
  placed: { label: 'Đã đặt', tone: 'default' },
  accepted: { label: 'Quán đã nhận', tone: 'live' },
  preparing: { label: 'Đang nấu', tone: 'live' },
  ready_for_pickup: { label: 'Sẵn sàng giao', tone: 'live' },
  picked_up: { label: 'Đã bàn giao', tone: 'live' },
  delivering: { label: 'Đang giao', tone: 'live' },
  delivered: { label: 'Đã giao', tone: 'success' },
  cancelled: { label: 'Đã hủy', tone: 'error' },
  failed: { label: 'Thất bại', tone: 'error' },
  expired: { label: 'Đã hết hạn', tone: 'error' },
};

const PAY_STATUS = {
  unpaid: { label: 'Chưa thanh toán', tone: 'warning' },
  paid: { label: 'Đã thanh toán', tone: 'success' },
  failed: { label: 'Thanh toán lỗi', tone: 'error' },
  refunded: { label: 'Đã hoàn tiền', tone: 'default' },
  pending: { label: 'Đang xử lý', tone: 'warning' },
  expired: { label: 'Đã hết hạn', tone: 'error' },
};

const PAYMENT_METHODS = {
  cod: 'Tiền mặt (COD)',
  vnpay: 'VNPAY',
};

const PAYMENT_TRANSACTION_STATUS = {
  initiated: 'Đang khởi tạo',
  pending: 'Chờ thanh toán',
  succeeded: 'Thành công',
  failed: 'Thất bại',
  cancelled: 'Đã hủy',
};

const REFUND_STATUS = {
  initiated: 'Chờ đối soát',
  succeeded: 'Hoàn tiền thành công',
  failed: 'Hoàn tiền thất bại',
};

const CANCELLABLE_ORDER_STATUSES = new Set(['placed', 'accepted', 'preparing', 'ready_for_pickup']);

const PAGE_SIZE = 10;

export default function AdminOrders() {
  const { pushToast } = useApp();
  const [orders, setOrders] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);

  const [searchText, setSearchText] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [paymentMethod, setPaymentMethod] = useState('all');
  const [paymentStatus, setPaymentStatus] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [exporting, setExporting] = useState(false);

  const setPreset = (daysAgo) => {
    if (daysAgo === null) {
      setFromDate('');
      setToDate('');
    } else {
      setFromDate(calcDateStr(daysAgo));
      setToDate(todayStr);
    }
    setPage(1);
  };

  const activePresetValue = (() => {
    if (!fromDate && !toDate) return 'all';
    if (toDate !== todayStr) return 'custom';
    if (fromDate === todayStr) return 'today';
    if (fromDate === calcDateStr(6)) return '7d';
    if (fromDate === calcDateStr(29)) return '30d';
    if (fromDate === minDateStr) return '90d';
    return 'custom';
  })();

  // Modal State
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState('');
  const [cancelling, setCancelling] = useState(false);

  // Refund reconciliation (Slice 6): pending QueryDR queue + manual resolve
  const [pendingRefunds, setPendingRefunds] = useState([]);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [reconcilingId, setReconcilingId] = useState(null);
  const [resolveTarget, setResolveTarget] = useState(null);
  const [resolveOutcome, setResolveOutcome] = useState('succeeded');
  const [resolveReason, setResolveReason] = useState('');
  const [resolveGatewayTxnId, setResolveGatewayTxnId] = useState('');
  const [resolveError, setResolveError] = useState('');
  const [resolving, setResolving] = useState(false);

  const loadPendingRefunds = useCallback(async () => {
    setPendingLoading(true);
    try {
      const data = await fetchAdminRefunds({ status: 'initiated', limit: 20 });
      setPendingRefunds(data.items || []);
      setPendingTotal(data.pagination?.total ?? (data.items || []).length);
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Lỗi tải hàng chờ đối soát',
        message: err.message || 'Không thể kết nối tới server.',
      });
    } finally {
      setPendingLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    loadPendingRefunds();
  }, [loadPendingRefunds]);

  // Debounce search text
  useEffect(() => {
    const handle = setTimeout(() => {
      setDebouncedSearch(searchText);
      setPage(1);
    }, 250);
    return () => clearTimeout(handle);
  }, [searchText]);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAdminOrders({
        status,
        paymentMethod,
        paymentStatus,
        q: debouncedSearch,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        page,
      });
      setOrders(data.items || []);
      setTotal(data.pagination?.total ?? 0);
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Lỗi tải đơn hàng',
        message: err.message || 'Không thể kết nối tới server.',
      });
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, fromDate, page, paymentMethod, paymentStatus, pushToast, status, toDate]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const handleOpenDetail = async (order) => {
    setSelectedOrder(order);
    try {
      const data = await fetchAdminOrderDetail(order.id);
      setSelectedOrder(data.order);
    } catch (error) {
      pushToast({
        kind: 'error',
        title: 'Không thể tải chi tiết đơn',
        message: error.message || 'Vui lòng thử lại.',
      });
    }
  };

  const handleCancelClick = (o) => {
    setCancelTarget({ id: o.id, code: o.order_code, isPaid: o.payment_status === 'paid' });
    setCancelReason('');
    setCancelError('');
  };

  const handleShippingStatus = async (order, action) => {
    try {
      await updateAdminOrderShippingStatus(order.id, action);
      pushToast({
        kind: 'success',
        title: 'Đã cập nhật đang giao',
        message: `Đơn ${order.order_code} đã được cập nhật.`,
      });
      loadOrders();
      if (selectedOrder?.id === order.id) handleOpenDetail(order);
    } catch (error) {
      pushToast({ kind: 'error', title: 'Không thể cập nhật giao vận', message: error.message });
    }
  };

  const handleConfirmCancel = async () => {
    if (!cancelReason.trim()) {
      setCancelError('Vui lòng nhập lý do hủy đơn.');
      return;
    }

    setCancelling(true);
    try {
      const result = await cancelAdminOrder(cancelTarget.id, cancelReason.trim());
      if (result?.code === 'REFUND_RECONCILIATION_REQUIRED') {
        pushToast({
          kind: 'warning',
          title: 'Kết quả hoàn tiền chưa chắc chắn',
          message: `Đơn ${cancelTarget.code} chưa bị hủy và đang chờ đối soát VNPay (QueryDR) trong hàng chờ bên dưới.`,
        });
        setCancelTarget(null);
        loadOrders();
        loadPendingRefunds();
        return;
      }
      pushToast({
        kind: 'success',
        title: 'Hủy đơn hàng thành công',
        message: `Đơn ${cancelTarget.code} đã được hủy ${cancelTarget.isPaid ? 'và hoàn tiền tự động' : ''}.`,
      });
      setCancelTarget(null);
      loadOrders();
      loadPendingRefunds();
    } catch (err) {
      setCancelError(err.message || 'Hủy đơn hàng thất bại.');
    } finally {
      setCancelling(false);
    }
  };

  const refreshAfterRefundAction = (orderId) => {
    loadPendingRefunds();
    loadOrders();
    if (orderId && selectedOrder?.id === orderId) {
      handleOpenDetail({ id: orderId });
    }
  };

  const handleReconcileRefund = async (refund) => {
    setReconcilingId(refund.id);
    try {
      const data = await reconcileAdminRefund(refund.id);
      if (data?.code === 'REFUND_RECONCILIATION_REQUIRED') {
        pushToast({
          kind: 'warning',
          title: 'Vẫn chờ đối soát',
          message: data.reason || 'VNPay chưa xác nhận kết quả. Hệ thống sẽ thử lại theo lịch giãn cách.',
        });
      } else if (data?.outcome === 'succeeded') {
        pushToast({
          kind: 'success',
          title: 'Đối soát QueryDR thành công',
          message: 'VNPay xác nhận đã hoàn tiền. Đơn hàng đã được hủy và voucher đã được giải phóng.',
        });
      } else if (data?.outcome === 'failed') {
        pushToast({
          kind: 'warning',
          title: 'VNPay xác nhận chưa hoàn tiền',
          message: data.reason || 'Khoản hoàn tiền đã được đánh dấu thất bại và có thể thử lại.',
        });
      } else if (data?.outcome === 'already_terminal') {
        pushToast({
          kind: 'info',
          title: 'Khoản hoàn tiền đã có kết quả cuối',
          message: 'Không cần đối soát lại; trạng thái không thay đổi.',
        });
      }
      refreshAfterRefundAction(refund.orderId ?? refund.order_id);
    } catch (err) {
      pushToast({
        kind: err.status === 409 || err.status === 429 ? 'warning' : 'error',
        title: 'Đối soát thất bại',
        message: err.message || 'Không thể đối soát với VNPay.',
      });
    } finally {
      setReconcilingId(null);
    }
  };

  const handleOpenResolve = (refund) => {
    setResolveTarget({
      id: refund.id,
      orderId: refund.orderId ?? refund.order_id ?? null,
      orderCode: refund.orderCode ?? refund.order_code ?? '',
    });
    setResolveOutcome('succeeded');
    setResolveReason('');
    setResolveGatewayTxnId('');
    setResolveError('');
  };

  const handleConfirmResolve = async () => {
    const cleanReason = resolveReason.trim();
    if (cleanReason.length < 10) {
      setResolveError('Lý do xử lý thủ công phải có ít nhất 10 ký tự.');
      return;
    }
    if (resolveOutcome === 'succeeded' && !resolveGatewayTxnId.trim()) {
      setResolveError('Mã giao dịch hoàn tiền là bắt buộc khi xác nhận đã hoàn tiền.');
      return;
    }
    setResolving(true);
    try {
      const targetOrderId = resolveTarget.orderId;
      await resolveAdminRefund(resolveTarget.id, {
        resolution: resolveOutcome,
        reason: cleanReason,
        gatewayTxnId: resolveGatewayTxnId.trim() || undefined,
      });
      pushToast({
        kind: 'success',
        title: 'Đã xử lý thủ công khoản hoàn tiền',
        message: resolveOutcome === 'succeeded'
          ? 'Đã ghi nhận hoàn tiền thành công và hủy đơn hàng.'
          : 'Đã ghi nhận chưa hoàn tiền; đơn hàng giữ nguyên để thử lại.',
      });
      setResolveTarget(null);
      refreshAfterRefundAction(targetOrderId);
    } catch (err) {
      setResolveError(err.message || 'Xử lý thủ công thất bại.');
    } finally {
      setResolving(false);
    }
  };

  const handleExportCsv = async () => {
    try {
      setExporting(true);
      const data = await fetchAdminOrders({
        status,
        paymentMethod,
        paymentStatus,
        q: debouncedSearch,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        page: 1,
        limit: 10000,
      });

      const ordersToExport = data?.items || [];
      if (!ordersToExport.length) {
        pushToast({
          kind: 'warning',
          title: 'Không có dữ liệu',
          message: 'Không tìm thấy đơn hàng nào phù hợp với bộ lọc hiện tại để xuất CSV.',
        });
        return;
      }

      const rows = ordersToExport.map((o) => ({
        'Mã đơn': o.order_code,
        'Khách hàng': o.customer_name,
        'Email khách': o.customer_email || '',
        'Quán ăn': o.restaurant_name,
        'Tổng tiền (VND)': Number(o.total_amount),
        'Trạng thái đơn': ORDER_STATUS[o.status]?.label || o.status,
        'Phương thức': PAYMENT_METHODS[o.payment_method] || o.payment_method,
        'Trạng thái thanh toán': PAY_STATUS[o.payment_status]?.label || o.payment_status,
        'Ngày đặt': new Date(o.placed_at).toLocaleString('vi-VN'),
      }));

      const dateSuffix = fromDate && toDate
        ? `${fromDate}_den_${toDate}`
        : fromDate
          ? `tu_${fromDate}`
          : toDate
            ? `den_${toDate}`
            : new Date().toISOString().slice(0, 10);
      downloadCsv(`nomnom-admin-orders-${dateSuffix}.csv`, rows);
      pushToast({
        kind: 'success',
        title: 'Xuất CSV thành công',
        message: `Đã xuất toàn bộ ${ordersToExport.length} đơn hàng theo bộ lọc.`,
      });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Xuất CSV thất bại',
        message: err.message || 'Không thể tải toàn bộ danh sách đơn hàng.',
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-base">
      <div>
        <div className="text-caption-uppercase text-body">Vận hành</div>
        <h1 className="text-display-lg text-ink">Đơn hàng toàn hệ thống</h1>
        <p className="mt-xs text-body-sm text-body">
          Theo dõi đơn theo trạng thái, khoảng ngày và thanh toán. Hỗ trợ tra cứu, can thiệp khi cần.
        </p>
      </div>

      <div className="flex flex-col gap-sm">
        {/* Row 1: Left = Tabs + DatePicker, Right = Button Xuất CSV */}
        <div className="flex flex-wrap items-center justify-between gap-sm">
          <div className="flex flex-wrap items-center gap-xs">
            <Tabs
              size="sm"
              items={[
                { value: 'all', label: 'Tất cả' },
                { value: 'today', label: 'Hôm nay' },
                { value: '7d', label: '7 ngày' },
                { value: '30d', label: '30 ngày' },
                { value: '90d', label: '90 ngày' },
              ]}
              value={activePresetValue}
              onChange={(val) => {
                if (val === 'all') setPreset(null);
                else if (val === 'today') setPreset(0);
                else if (val === '7d') setPreset(6);
                else if (val === '30d') setPreset(29);
                else if (val === '90d') setPreset(90);
              }}
            />

            {/* Direct date pickers */}
            <div className="inline-flex h-9 items-center gap-1.5 rounded-md border border-hairline-strong bg-surface-card px-sm text-caption text-ink shrink-0">
              <Icon name="calendar" size={15} className="text-body shrink-0" />
              <input
                type="date"
                value={fromDate}
                min={minDateStr}
                max={toDate || todayStr}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setPage(1);
                }}
                title="Từ ngày"
                aria-label="Từ ngày"
                className="bg-transparent text-ink text-caption font-medium outline-none cursor-pointer"
              />
              <span className="text-body text-caption font-medium">–</span>
              <input
                type="date"
                value={toDate}
                min={fromDate || minDateStr}
                max={todayStr}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setPage(1);
                }}
                title="Đến ngày"
                aria-label="Đến ngày"
                className="bg-transparent text-ink text-caption font-medium outline-none cursor-pointer"
              />
              {(fromDate || toDate) && (
                <button
                  type="button"
                  onClick={() => {
                    setFromDate('');
                    setToDate('');
                    setPage(1);
                  }}
                  className="ml-1 text-caption text-body hover:text-ink font-bold"
                  title="Xóa lọc ngày"
                >
                  ✕
                </button>
              )}
            </div>
          </div>

          <Button
            variant="secondary"
            size="sm"
            leadingIcon="download"
            onClick={handleExportCsv}
            loading={exporting}
            disabled={total === 0 || exporting}
          >
            Xuất CSV
          </Button>
        </div>

        {/* Row 2: Left = Search Input, Right = 3 Select Dropdowns */}
        <div className="flex flex-col gap-sm md:flex-row md:items-center md:justify-between">
          <div className="relative w-full md:w-80 shrink-0 h-9">
            <Icon
              name="search"
              size={16}
              className="pointer-events-none absolute left-sm top-1/2 -translate-y-1/2 text-body"
            />
            <input
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Tìm mã đơn, khách hoặc quán…"
              aria-label="Tìm kiếm đơn hàng"
              className="h-full w-full rounded-md border border-hairline-strong bg-surface-card pl-9 pr-base text-body-sm text-ink outline-none placeholder:text-muted focus:border-ink transition-colors"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-xs">
            <Select
              aria-label="Trạng thái đơn hàng"
              className="w-full sm:w-auto md:w-44"
              fieldClassName="!h-9 !px-sm text-caption"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              options={[
                { value: 'all', label: 'Mọi trạng thái đơn' },
                ...Object.entries(ORDER_STATUS).map(([value, meta]) => ({ value, label: meta.label })),
              ]}
            />
            <Select
              aria-label="Phương thức thanh toán"
              className="w-full sm:w-auto md:w-36"
              fieldClassName="!h-9 !px-sm text-caption"
              value={paymentMethod}
              onChange={(e) => {
                setPaymentMethod(e.target.value);
                setPage(1);
              }}
              options={[
                { value: 'all', label: 'Mọi phương thức' },
                { value: 'cod', label: 'Tiền mặt (COD)' },
                { value: 'vnpay', label: 'Ví VNPAY' },
              ]}
            />
            <Select
              aria-label="Trạng thái thanh toán"
              className="w-full sm:w-auto md:w-36"
              fieldClassName="!h-9 !px-sm text-caption"
              value={paymentStatus}
              onChange={(e) => {
                setPaymentStatus(e.target.value);
                setPage(1);
              }}
              options={[
                { value: 'all', label: 'Mọi thanh toán' },
                ...Object.entries(PAY_STATUS).map(([value, meta]) => ({ value, label: meta.label })),
              ]}
            />
          </div>
        </div>
      </div>

      {/* Hàng chờ đối soát hoàn tiền VNPay (QueryDR) */}
      <Card padded={false} className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-hairline px-base py-sm">
          <div className="flex items-center gap-sm">
            <span className="text-title-sm font-semibold text-ink">Hoàn tiền chờ đối soát</span>
            <Badge tone="warning">{pendingTotal} đang chờ</Badge>
          </div>
          <Button variant="secondary" size="sm" onClick={loadPendingRefunds} loading={pendingLoading}>
            Làm mới
          </Button>
        </div>
        {pendingRefunds.length === 0 ? (
          <p className="px-base py-sm text-body-sm text-body">
            Không có khoản hoàn tiền nào đang chờ đối soát QueryDR.
          </p>
        ) : (
          <ul className="divide-y divide-hairline">
            {pendingRefunds.map((refund) => (
              <li key={refund.id} className="flex flex-wrap items-center justify-between gap-sm px-base py-sm">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-xs">
                    <span className="nums text-body-sm font-semibold text-ink">{refund.orderCode}</span>
                    <Badge tone="warning">Chờ đối soát</Badge>
                    {refund.escalated && <Badge tone="error">Cần xử lý thủ công</Badge>}
                  </div>
                  <div className="mt-1 text-caption text-body">
                    {formatVnd(Number(refund.amount))} · Tạo lúc {new Date(refund.createdAt).toLocaleString('vi-VN')}
                    {refund.reconcileAttempts > 0 && ` · Đã đối soát ${refund.reconcileAttempts} lần`}
                    {refund.nextReconcileAt && ` · Lần sau ${new Date(refund.nextReconcileAt).toLocaleString('vi-VN')}`}
                  </div>
                  {refund.failureReason && (
                    <div className="mt-1 text-caption text-error">{refund.failureReason}</div>
                  )}
                  {Array.isArray(refund.auditLogs) && refund.auditLogs.length > 0 && (
                    <div className="mt-1 text-caption text-body">
                      Nhật ký gần nhất: {refund.auditLogs[0].action} lúc {new Date(refund.auditLogs[0].createdAt).toLocaleString('vi-VN')}
                      {refund.auditLogs[0].metadata?.lyDo ? ` — ${refund.auditLogs[0].metadata.lyDo}` : ''}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-xs">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handleReconcileRefund(refund)}
                    loading={reconcilingId === refund.id}
                    disabled={reconcilingId === refund.id}
                  >
                    Đối soát VNPay
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handleOpenResolve(refund)}
                    disabled={reconcilingId === refund.id}
                  >
                    Xử lý thủ công
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
              {pendingTotal > pendingRefunds.length && (
          <p className="border-t border-hairline px-base py-sm text-caption text-body">
            Chỉ hiển thị {pendingRefunds.length} khoản gần nhất trong tổng số {pendingTotal} khoản chờ đối soát.
          </p>
        )}
      </Card>

      {shouldShowInitialLoader(loading, orders) ? (
        <TableSkeleton rows={6} cols={6} />
      ) : orders.length === 0 ? (
        <EmptyState
          icon="package"
          title="Không tìm thấy đơn hàng phù hợp"
          message="Thử thay đổi bộ lọc ngày, trạng thái đơn hoặc từ khóa tìm kiếm."
        />
      ) : (
        <Card padded={false} className="overflow-hidden">
          <table className="hidden w-full text-left text-body-sm md:table">
            <thead className="bg-canvas-soft text-caption-uppercase text-body">
              <tr>
                <th className="px-base py-2">Mã đơn</th>
                <th className="px-base py-2">Khách</th>
                <th className="px-base py-2">Quán</th>
                <th className="px-base py-2 text-right">Tổng cộng</th>
                <th className="px-base py-2">Trạng thái đơn</th>
                <th className="px-base py-2">Thanh toán</th>
                <th className="px-base py-2">Thời gian</th>
                <th className="px-base py-2 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} className="border-t border-hairline hover:bg-canvas-soft">
                  <td className="nums px-base py-3 text-ink font-medium">{o.order_code}</td>
                  <td className="px-base py-3 text-body truncate max-w-[150px]" title={o.customer_email}>
                    {o.customer_name}
                  </td>
                  <td className="px-base py-3 text-body truncate max-w-[150px]">
                    {o.restaurant_name}
                  </td>
                  <td className="px-base py-3 nums text-right text-ink font-semibold">
                    {formatVnd(Number(o.total_amount))}
                  </td>
                  <td className="px-base py-3">
                    <Badge tone={ORDER_STATUS[o.status]?.tone || 'default'}>
                      {ORDER_STATUS[o.status]?.label || o.status}
                    </Badge>
                  </td>
                  <td className="px-base py-3">
                    <Badge tone={PAY_STATUS[o.payment_status]?.tone || 'default'}>
                      {PAY_STATUS[o.payment_status]?.label || o.payment_status}
                    </Badge>
                  </td>
                  <td className="px-base py-3 text-body text-xs">
                    {new Date(o.placed_at).toLocaleString('vi-VN')}
                  </td>
                  <td className="px-base py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button variant="secondary" size="sm" onClick={() => handleOpenDetail(o)}>
                        Chi tiết
                      </Button>
                      {CANCELLABLE_ORDER_STATUSES.has(o.status) && (
                        <Button variant="secondary" size="sm" onClick={() => handleCancelClick(o)}>
                          Hủy đơn
                        </Button>
                      )}
                      {['ready_for_pickup', 'picked_up'].includes(o.status) && (
                        <Button variant="secondary" size="sm" onClick={() => handleShippingStatus(o, 'delivering')}>
                          Xác nhận đang giao
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Mobile view */}
          <ul className="divide-y divide-hairline md:hidden">
            {orders.map((o) => (
              <li key={o.id} className="p-base hover:bg-canvas-soft">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="nums text-body-sm font-semibold text-ink">{o.order_code}</div>
                    <div className="text-caption text-body truncate">
                      {o.customer_name} · {o.restaurant_name}
                    </div>
                    <div className="text-caption text-body">
                      {new Date(o.placed_at).toLocaleString('vi-VN')}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="nums text-body-sm font-semibold text-ink">
                      {formatVnd(Number(o.total_amount))}
                    </div>
                    <Badge tone={ORDER_STATUS[o.status]?.tone || 'default'}>
                      {ORDER_STATUS[o.status]?.label || o.status}
                    </Badge>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Badge tone={PAY_STATUS[o.payment_status]?.tone || 'default'}>
                    {PAY_STATUS[o.payment_status]?.label || o.payment_status}
                  </Badge>
                  <Button variant="secondary" size="sm" onClick={() => handleOpenDetail(o)}>
                    Chi tiết
                  </Button>
                  {CANCELLABLE_ORDER_STATUSES.has(o.status) && (
                    <Button variant="secondary" size="sm" onClick={() => handleCancelClick(o)}>
                      Hủy đơn
                    </Button>
                  )}
                  {['ready_for_pickup', 'picked_up'].includes(o.status) && (
                    <Button variant="secondary" size="sm" onClick={() => handleShippingStatus(o, 'delivering')}>
                      Xác nhận đang giao
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>

          <div className="border-t border-hairline px-base py-sm">
            <Pagination total={total} pageSize={PAGE_SIZE} page={page} onChange={setPage} />
          </div>
        </Card>
      )}

      {/* Modal Hủy đơn */}
      <Modal
        open={!!cancelTarget}
        onClose={() => setCancelTarget(null)}
        title={`Hủy đơn hàng ${cancelTarget?.code}`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCancelTarget(null)} disabled={cancelling}>
              Bỏ qua
            </Button>
            <Button onClick={handleConfirmCancel} disabled={cancelling}>
              {cancelling ? 'Đang hủy...' : 'Xác nhận hủy'}
            </Button>
          </>
        }
      >
        <div className="space-y-base">
          <p className="text-body-sm text-body">
            Bạn có chắc chắn muốn hủy đơn hàng <strong>{cancelTarget?.code}</strong>?
            {cancelTarget?.isPaid && (
              <span className="block mt-2 text-error font-medium">
                Đơn đã thanh toán chỉ được hủy sau khi VNPAY xác nhận hoàn tiền.
              </span>
            )}
          </p>
          <Input
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            hint="Lý do hủy đơn"
            error={cancelError}
            placeholder="Nhập lý do hủy đơn (bắt buộc)..."
            required
          />
        </div>
      </Modal>

      {/* Modal Xử lý thủ công hoàn tiền */}
      <Modal
        open={!!resolveTarget}
        onClose={() => setResolveTarget(null)}
        title={`Xử lý thủ công hoàn tiền ${resolveTarget?.orderCode || ''}`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setResolveTarget(null)} disabled={resolving}>
              Bỏ qua
            </Button>
            <Button onClick={handleConfirmResolve} disabled={resolving}>
              {resolving ? 'Đang xử lý...' : 'Xác nhận xử lý'}
            </Button>
          </>
        }
      >
        <div className="space-y-base">
          <p className="text-body-sm text-error font-medium">
            Hành động này không thể hoàn tác và sẽ được ghi vào nhật ký kiểm toán.
            Chỉ chọn "Đã hoàn tiền" khi bạn đã xác minh trên cổng VNPay rằng khoản hoàn tiền này đã hoàn tất.
          </p>
          <Select
            aria-label="Kết quả xử lý thủ công"
            value={resolveOutcome}
            onChange={(e) => setResolveOutcome(e.target.value)}
            options={[
              { value: 'succeeded', label: 'Đã hoàn tiền thành công' },
              { value: 'failed', label: 'Chưa hoàn tiền (thất bại)' },
            ]}
          />
          <Input
            value={resolveGatewayTxnId}
            onChange={(e) => setResolveGatewayTxnId(e.target.value)}
            hint="Mã giao dịch hoàn tiền VNPay (bắt buộc khi đã hoàn tiền)"
            placeholder="Nhập mã giao dịch VNPay..."
            required={resolveOutcome === 'succeeded'}
          />
          <Input
            value={resolveReason}
            onChange={(e) => setResolveReason(e.target.value)}
            hint="Lý do xử lý (bắt buộc, tối thiểu 10 ký tự)"
            error={resolveError}
            placeholder="Nhập lý do xử lý thủ công..."
            required
          />
        </div>
      </Modal>

      {/* Modal Chi tiết đơn hàng */}
      <Modal
        open={!!selectedOrder}
        onClose={() => setSelectedOrder(null)}
        title={`Chi tiết đơn hàng ${selectedOrder?.order_code}`}
        size="md"
        footer={
          <Button variant="secondary" onClick={() => setSelectedOrder(null)}>
            Đóng
          </Button>
        }
      >
        {selectedOrder && (
          <div className="space-y-base text-body-sm">
            <div className="grid grid-cols-2 gap-sm border-b border-hairline pb-sm">
              <div>
                <span className="text-caption text-body block">Khách hàng</span>
                <span className="font-semibold text-ink block">{selectedOrder.customer_name}</span>
                <span className="text-caption text-body block">{selectedOrder.customer_email}</span>
                {selectedOrder.customer_phone && selectedOrder.customer_phone !== 'null' && (
                  <span className="text-caption text-body block">SĐT: {selectedOrder.customer_phone}</span>
                )}
              </div>
              <div>
                <span className="text-caption text-body block">Cửa hàng</span>
                <span className="font-semibold text-ink block">{selectedOrder.restaurant_name}</span>
              </div>
            </div>

            <div className="border-b border-hairline pb-sm space-y-xs">
              <span className="text-caption text-body block">Địa chỉ giao hàng</span>
              <span className="text-ink leading-relaxed block">{selectedOrder.delivery_address_snapshot}</span>
              {selectedOrder.customer_note && (
                <div className="mt-xs bg-canvas-soft p-xs rounded border border-hairline text-xs">
                  <span className="font-medium text-ink">Ghi chú của khách:</span> {selectedOrder.customer_note}
                </div>
              )}
            </div>

            <div className="border-b border-hairline pb-sm space-y-xs">
              <span className="text-caption text-body block">Thông tin thanh toán & vận chuyển</span>
              <div className="grid grid-cols-2 gap-xs">
                <div>
                  <span className="text-body block">Hình thức: {PAYMENT_METHODS[selectedOrder.payment_method] || 'Chưa xác định'}</span>
                  <span className="text-body block">Khoảng cách: {selectedOrder.distance_km} km</span>
                </div>
                <div>
                  <div className="flex items-center gap-xs">
                    <span className="text-body">Đơn hàng:</span>
                    <Badge tone={ORDER_STATUS[selectedOrder.status]?.tone || 'default'}>
                      {ORDER_STATUS[selectedOrder.status]?.label || selectedOrder.status}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-xs mt-xs">
                    <span className="text-body">Thanh toán:</span>
                    <Badge tone={PAY_STATUS[selectedOrder.payment_status]?.tone || 'default'}>
                      {PAY_STATUS[selectedOrder.payment_status]?.label || selectedOrder.payment_status}
                    </Badge>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-xs">
              <span className="text-caption text-body block">Chi tiết tài chính</span>
              <div className="bg-canvas-soft p-sm rounded-lg space-y-xs font-mono text-ink">
                <div className="flex justify-between">
                  <span>Giá trị món ăn:</span>
                  <span>{formatVnd(Number(selectedOrder.subtotal))}</span>
                </div>
                <div className="flex justify-between">
                  <span>Phí giao hàng:</span>
                  <span>{formatVnd(Number(selectedOrder.delivery_fee))}</span>
                </div>
                <div className="flex justify-between text-success">
                  <span>Khuyến mãi:</span>
                  <span>-{formatVnd(Number(selectedOrder.discount_amount))}</span>
                </div>
                <div className="flex justify-between border-t border-hairline-strong pt-xs font-semibold text-title-sm text-ink">
                  <span>Tổng tiền thanh toán:</span>
                  <span>{formatVnd(Number(selectedOrder.total_amount))}</span>
                </div>

                <div className="border-t border-hairline pt-xs mt-xs text-xs text-body font-sans space-y-1">
                  <div className="flex justify-between">
                    <span>Quán nhận được:</span>
                    <span>{formatVnd(Number(selectedOrder.merchant_earning))}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Nền tảng thu:</span>
                    <span>{formatVnd(Number(selectedOrder.platform_fee))}</span>
                  </div>
                </div>
              </div>
            </div>

            {Array.isArray(selectedOrder.payments) && selectedOrder.payments.length > 0 && (
              <div className="border-t border-hairline pt-sm">
                <span className="text-caption text-body block">Lịch sử thanh toán</span>
                <div className="mt-xs space-y-xs">
                  {selectedOrder.payments.map((payment) => (
                    <div key={payment.id} className="flex flex-wrap items-center justify-between gap-sm rounded-md bg-canvas-soft p-sm">
                      <div>
                        <div className="text-ink">{PAYMENT_METHODS[payment.method] || 'Phương thức khác'} · {PAYMENT_TRANSACTION_STATUS[payment.status] || 'Không xác định'}</div>
                        <div className="mt-1 text-caption text-body">{payment.gateway_txn_id ? `Mã giao dịch: ${payment.gateway_txn_id}` : 'Chưa có mã giao dịch'}</div>
                      </div>
                      <div className="nums text-ink">{formatVnd(Number(payment.amount))}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {Array.isArray(selectedOrder.refunds) && selectedOrder.refunds.length > 0 && (
              <div className="border-t border-hairline pt-sm">
                <span className="text-caption text-body block">Lịch sử hoàn tiền</span>
                <div className="mt-xs space-y-xs">
                  {selectedOrder.refunds.map((refund) => (
                    <div key={refund.id} className="flex flex-wrap items-center justify-between gap-sm rounded-md bg-canvas-soft p-sm">
                      <div>
                        <div className="text-ink">{REFUND_STATUS[refund.status] || 'Không xác định'}</div>
                        <div className="mt-1 text-caption text-body">{refund.gateway_txn_id ? `Mã giao dịch: ${refund.gateway_txn_id}` : refund.failure_reason || 'Đang chờ cổng thanh toán phản hồi'}</div>
                        {refund.status === 'initiated' && (
                          <div className="mt-1 text-caption text-body">
                            Đã đối soát {Number(refund.reconcile_attempts || 0)} lần
                            {refund.next_reconcile_at ? ` · Lần sau ${new Date(refund.next_reconcile_at).toLocaleString('vi-VN')}` : ''}
                          </div>
                        )}
                        {refund.status === 'initiated' && (
                          <div className="mt-2 flex flex-wrap gap-xs">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => handleReconcileRefund({ ...refund, orderId: refund.order_id })}
                              loading={reconcilingId === refund.id}
                              disabled={reconcilingId === refund.id}
                            >
                              Đối soát VNPay
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => handleOpenResolve({ ...refund, orderCode: selectedOrder.order_code })}
                              disabled={reconcilingId === refund.id}
                            >
                              Xử lý thủ công
                            </Button>
                          </div>
                        )}
                      </div>
                      <div className="nums text-ink">{formatVnd(Number(refund.amount))}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {Array.isArray(selectedOrder.items) && selectedOrder.items.length > 0 && (
              <div className="border-t border-hairline pt-sm">
                <span className="text-caption text-body block">Món trong đơn</span>
                <div className="mt-xs space-y-xs">
                  {selectedOrder.items.map((item) => (
                    <div key={item.id} className="flex justify-between gap-sm">
                      <span className="text-ink">{item.quantity} x {item.item_name_snapshot}</span>
                      <span>{formatVnd(Number(item.line_subtotal))}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {Array.isArray(selectedOrder.statusLogs) && selectedOrder.statusLogs.length > 0 && (
              <div className="border-t border-hairline pt-sm">
                <span className="text-caption text-body block">Lịch sử trạng thái</span>
                <ol className="mt-xs space-y-xs">
                  {selectedOrder.statusLogs.map((log) => (
                    <li key={log.id} className="flex justify-between gap-sm">
                      <span className="text-ink">{log.from_status ? (ORDER_STATUS[log.from_status]?.label || 'Chưa xác định') + ' → ' : ''}{ORDER_STATUS[log.to_status]?.label || 'Chưa xác định'}</span>
                      <span className="text-caption text-body">{new Date(log.created_at).toLocaleString('vi-VN')}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {selectedOrder.status === 'cancelled' && (
              <div className="bg-error/5 p-sm rounded-lg border border-error/20 text-xs text-error space-y-xs">
                <div className="font-semibold">Đơn hàng bị hủy:</div>
                <div>Lý do: {selectedOrder.cancel_reason || 'Không có lý do cụ thể'}</div>
                <div>Hủy lúc: {selectedOrder.cancelled_at ? new Date(selectedOrder.cancelled_at).toLocaleString() : 'Không rõ'}</div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
