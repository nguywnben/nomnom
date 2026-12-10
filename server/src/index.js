import cors from 'cors';
import express from 'express';
import 'dotenv/config';
import homeRoutes from './routes/home.routes.js';
import authRoutes from './routes/auth.routes.js';
import merchantRoutes from './routes/merchant.routes.js';
import meRoutes from './routes/me.routes.js';
import restaurantRoutes from './routes/restaurants.routes.js';
import cartRoutes from './routes/cart.routes.js';
import cuisinesRoutes from './routes/cuisines.routes.js';
import adminRoutes from './routes/admin.routes.js';
import uploadsRoutes from './routes/uploads.routes.js';
import ordersRoutes from './routes/orders.routes.js';
import paymentsRoutes from './routes/payments.routes.js';
import vouchersRoutes from './routes/vouchers.routes.js';
import menuItemsRoutes from './routes/menuItems.routes.js';
import notificationsRoutes from './routes/notifications.routes.js';
import merchantFinanceRoutes from './routes/merchant-finance.routes.js';
import adminFinanceRoutes from './routes/admin-finance.routes.js';
import chatRoutes from './routes/chat.routes.js';
import shippingRoutes from './routes/shipping.routes.js';
import locationsRoutes from './routes/locations.routes.js';
import demoRoutes from './routes/demo.routes.js';
import { resetDemoDatabase } from './lib/demoReset.js';
import { assertDemoModeAllowedInProduction, isDemoModeEnabled } from './lib/demoGuard.js';
import { creditMerchantForDeliveredOrder } from './lib/merchantOrders.js';
import { canAutomaticallyCancelOrder } from './lib/orderExpiry.js';
import { normalizeWorkerBatchSize } from './lib/workerBatch.js';
import pool, { verifyDbConnection } from './db/pool.js';
import { assertRequiredSchema } from './lib/schemaCheck.js';
import {
  assertCorsConfig,
  createRateLimiter,
  getAllowedOrigins,
  resolveTrustProxy,
  securityHeaders,
} from './middleware/security.js';
import { assertJwtSecretStrong } from './lib/auth.js';
import { assertCookieConfig } from './lib/cookies.js';

assertJwtSecretStrong();
assertCookieConfig();
assertCorsConfig();
assertDemoModeAllowedInProduction();

const app = express();
const port = Number(process.env.PORT ?? 3000);
const authRateLimit = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 60 });
const orderExpiryBatchSize = normalizeWorkerBatchSize(process.env.ORDER_EXPIRY_BATCH_SIZE);
let orderExpiryWorkerRunning = false;

app.disable('x-powered-by');
// Derive req.ip from TRUST_PROXY (Express/proxy-addr); never parse
// X-Forwarded-For manually, which lets clients spoof their IP.
app.set('trust proxy', resolveTrustProxy());
const allowedOrigins = getAllowedOrigins();
app.use(securityHeaders);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  }),
);
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'nomnom-api' });
});

app.use('/api/v1/home', homeRoutes);
app.use('/api/v1/me/notifications', notificationsRoutes);
  app.use('/api/v1/admin', adminFinanceRoutes);
  app.use('/api/v1/chat', chatRoutes);
  app.use('/api/v1/auth', authRateLimit, authRoutes);
  app.use('/api/v1/merchant', merchantRoutes);
  app.use('/api/v1/merchant/me', merchantFinanceRoutes);
app.use('/api/v1/me', meRoutes);
app.use('/api/v1/restaurants', restaurantRoutes);
app.use('/api/v1/cart', cartRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/cuisines', cuisinesRoutes);
app.use('/api/v1/uploads', uploadsRoutes);
app.use('/api/v1/orders', ordersRoutes);
app.use('/api/v1/payments', paymentsRoutes);
app.use('/api/v1/vouchers', vouchersRoutes);
app.use('/api/v1/menu-items', menuItemsRoutes);
app.use('/api/v1/shipping', shippingRoutes);
app.use('/api/v1/locations', locationsRoutes);
if (isDemoModeEnabled()) {
  app.use('/api/v1/demo', demoRoutes);
}

app.use((err, _req, res, _next) => {
  if (err?.message === 'Request aborted' || err?.code === 'ECONNRESET' || err?.code === 'ECONNABORTED') {
    return;
  }

  console.error(err);
  const status =
    err.status ??
    (err.code === 'LIMIT_FILE_SIZE' ? 413 : err.code === 'LIMIT_UNEXPECTED_FILE' ? 400 : 500);
  const message =
    err.message ??
    (err.code === 'LIMIT_FILE_SIZE'
      ? 'File vượt quá dung lượng tối đa 5MB.'
      : err.code === 'LIMIT_UNEXPECTED_FILE'
        ? 'Chỉ được upload một file với field "file".'
        : 'Hệ thống đang gặp sự cố. Vui lòng thử lại sau.');
  res.status(status).json({
    error: status === 500 ? 'Hệ thống đang gặp sự cố. Vui lòng thử lại sau.' : message,
    ...(process.env.NODE_ENV !== 'production' && err.code ? { code: err.code } : {}),
  });
});

async function startOrderExpiryWorker() {
  console.log('[Expiry Worker] Khởi tạo worker tự động hủy đơn hết hạn thanh toán (30 phút)');
  setInterval(async () => {
    if (orderExpiryWorkerRunning) return;
    orderExpiryWorkerRunning = true;
    try {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();

        // Tìm các đơn hàng pending_payment hoặc payment_failed quá 30 phút
        const [expiredOrders] = await connection.query(
          `SELECT id, status FROM orders 
           WHERE status IN ('pending_payment', 'payment_failed') 
             AND created_at < DATE_SUB(NOW(), INTERVAL 30 MINUTE)
           ORDER BY id
           LIMIT ${orderExpiryBatchSize}
           FOR UPDATE SKIP LOCKED`
        );

          for (const order of expiredOrders) {
          console.log(`[Expiry Worker] Đơn hàng ID ${order.id} hết hạn (trạng thái hiện tại: ${order.status})`);
          
          // Cập nhật trạng thái đơn sang expired, payment_status sang failed
          await connection.query(
            "UPDATE orders SET status = 'expired', payment_status = 'failed' WHERE id = ?",
            [order.id]
          );

          // Cập nhật các giao dịch thanh toán pending/initiated sang failed
          await connection.query(
            "UPDATE payments SET status = 'failed', failure_reason = 'Order expired after 30 minutes' WHERE order_id = ? AND status IN ('initiated', 'pending')",
            [order.id]
          );

          // Nhả voucher nếu có
          await connection.query(
            "UPDATE voucher_redemptions SET status = 'released', released_at = NOW() WHERE order_id = ? AND status = 'reserved'",
            [order.id]
          );

          // Lưu status log
          await connection.query(
            `INSERT INTO order_status_logs (order_id, from_status, to_status, changed_by_role, note)
             VALUES (?, ?, 'expired', 'system', 'Tự động hủy do hết hạn thanh toán (quá 30 phút)')`,
            [order.id, order.status]
          );
          }

          const [deliveringOrders] = await connection.query(
            `SELECT id, order_code, customer_id, restaurant_id, merchant_earning
             FROM orders
             WHERE status = 'delivering'
               AND delivering_at < DATE_SUB(NOW(), INTERVAL 2 HOUR)
             ORDER BY id
             LIMIT ${orderExpiryBatchSize}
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
          }

          // 3. Tự động hủy đơn mới (placed) nếu quán không bấm nhận sau 10 phút
          const [stalePlacedOrders] = await connection.query(
            `SELECT o.id, o.order_code, o.customer_id, o.restaurant_id, o.total_amount, o.payment_status, r.owner_user_id AS merchant_user_id
             FROM orders o
             JOIN restaurants r ON r.id = o.restaurant_id
             WHERE o.status = 'placed'
               AND o.created_at < DATE_SUB(NOW(), INTERVAL 10 MINUTE)
             ORDER BY o.id
             LIMIT ${orderExpiryBatchSize}
             FOR UPDATE SKIP LOCKED`,
          );
          for (const order of stalePlacedOrders) {
            if (!canAutomaticallyCancelOrder({ paymentStatus: order.payment_status })) {
              continue;
            }
            console.log(`[Expiry Worker] Tự động hủy đơn ID ${order.id} (${order.order_code}) do quán không xác nhận sau 10 phút`);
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

          // 4. Tự động hủy đơn nếu quán nhận nhưng treo đang làm quá 60 phút
          const [stalePreparingOrders] = await connection.query(
            `SELECT o.id, o.order_code, o.customer_id, o.restaurant_id, o.total_amount, o.payment_status, r.owner_user_id AS merchant_user_id
             FROM orders o
             JOIN restaurants r ON r.id = o.restaurant_id
             WHERE o.status IN ('accepted', 'preparing')
               AND o.created_at < DATE_SUB(NOW(), INTERVAL 60 MINUTE)
             ORDER BY o.id
             LIMIT ${orderExpiryBatchSize}
             FOR UPDATE SKIP LOCKED`,
          );
          for (const order of stalePreparingOrders) {
            if (!canAutomaticallyCancelOrder({ paymentStatus: order.payment_status })) {
              continue;
            }
            console.log(`[Expiry Worker] Tự động hủy đơn ID ${order.id} (${order.order_code}) do quán treo làm món quá 60 phút`);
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

          // 5. Tự động đóng/hủy đơn treo qua ngày (chưa hoàn tất sau 12 giờ)
          const [staleOvernightOrders] = await connection.query(
            `SELECT o.id, o.order_code, o.status, o.customer_id, o.payment_status
             FROM orders o
             WHERE o.status IN ('accepted', 'preparing', 'ready_for_pickup')
               AND o.created_at < DATE_SUB(NOW(), INTERVAL 12 HOUR)
             ORDER BY o.id
             LIMIT ${orderExpiryBatchSize}
             FOR UPDATE SKIP LOCKED`,
          );
          for (const order of staleOvernightOrders) {
            if (!canAutomaticallyCancelOrder({ paymentStatus: order.payment_status })) {
              continue;
            }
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

        await connection.commit();
      } catch (err) {
        await connection.rollback();
        console.error('[Expiry Worker Error]', err);
      } finally {
        connection.release();
      }
    } catch (err) {
      console.error('[Expiry Worker Connection Error]', err);
    } finally {
      orderExpiryWorkerRunning = false;
    }
  }, 60000); // Chạy mỗi 60 giây
}

function startDemoAutoResetWorker() {
  if (!isDemoModeEnabled()) return;
  if (process.env.ENABLE_DEMO_AUTO_RESET !== 'true') return;

  console.log('[Demo] Bật cơ chế tự động khôi phục dữ liệu mẫu lúc 03:00 (GMT+7) hàng ngày.');
  let lastResetDate = null;

  setInterval(async () => {
    try {
      const now = new Date();
      const vnHours = (now.getUTCHours() + 7) % 24;
      const todayStr = now.toISOString().slice(0, 10);

      if (vnHours === 3 && lastResetDate !== todayStr) {
        lastResetDate = todayStr;
        console.log('[Demo Worker] Đang tự động khôi phục cơ sở dữ liệu mẫu lúc 03:00...');
        await resetDemoDatabase();
      }
    } catch (err) {
      console.error('[Demo Worker] Lỗi khi tự động khôi phục dữ liệu:', err.message);
    }
  }, 10 * 60 * 1000);
}

async function start() {
  // No DDL at startup (Slice 7): schema is owned by database/migrations/
  // via `npm run db:migrate`. Verify read-only and fail fast if behind.
  try {
    await verifyDbConnection();
    await assertRequiredSchema(pool);
  } catch (err) {
    if (String(err?.message ?? '').startsWith('[DB] Required schema is missing')) {
      console.error(err.message);
      process.exit(1);
    }
    console.error('[DB] Kết nối MySQL THẤT BẠI:', err.message);
    console.error(
      '[DB] Railway: service nomnom → Variables → MYSQL_URL = ${{MySQL.MYSQL_URL}} (internal). Xóa DB_PASSWORD copy tay.',
    );
    process.exit(1);
  }

  app.listen(port, () => {
    console.log(`NomNom API http://localhost:${port}`);
    startOrderExpiryWorker();
    startDemoAutoResetWorker();
  });
}

start();
