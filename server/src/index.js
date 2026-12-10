import { hostname } from 'node:os';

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
import { normalizeWorkerBatchSize } from './lib/workerBatch.js';
import { installSignalShutdown } from './lib/gracefulShutdown.js';
import {
  normalizeRefundBatchSize,
  normalizeRefundDeadlineMs,
  normalizeShutdownTimeoutMs,
  normalizeWorkerIntervalMs,
  resolveInlineWorkerEnabled,
} from './lib/workerConfig.js';
import { createWorkerLogger, defaultInstanceId } from './lib/workerLog.js';
import { startOrderLifecycleWorker } from './workers/orderLifecycleWorker.js';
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
const workerInstanceId = defaultInstanceId(hostname());
const workerLogger = createWorkerLogger({
  service: 'nomnom-api',
  entryPoint: 'web-inline-worker',
  instanceId: workerInstanceId,
});
let inlineWorker = null;
let demoWorker = null;
let httpServer = null;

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

// Order-lifecycle sweeps live in workers/orderLifecycleWorker.js
// (Slice 8). The web process only runs them inline when
// ENABLE_INLINE_WORKER resolves true (dev default; production default
// false — run `npm run start:worker` as its own process instead).

function closeHttpServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections?.();
  });
}

function startDemoAutoResetWorker() {
  if (!isDemoModeEnabled()) return null;
  if (process.env.ENABLE_DEMO_AUTO_RESET !== 'true') return null;

  console.log('[Demo] Bật cơ chế tự động khôi phục dữ liệu mẫu lúc 03:00 (GMT+7) hàng ngày.');
  let lastResetDate = null;
  let inFlight = null;

  const timer = setInterval(() => {
    inFlight = (async () => {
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
    })();
  }, 10 * 60 * 1000);
  timer.unref?.();

  return {
    stop: async () => {
      clearInterval(timer);
      await inFlight?.catch(() => {});
    },
  };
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

  // Graceful shutdown (Slice 8): close HTTP first so no new work is
  // accepted, then stop the inline/demo workers (awaiting any in-flight
  // tick/reset), then end the pool. Bounded by SHUTDOWN_TIMEOUT_MS; a
  // second signal forces exit.
  installSignalShutdown({
    logger: workerLogger,
    timeoutMs: normalizeShutdownTimeoutMs(process.env.SHUTDOWN_TIMEOUT_MS),
    run: async () => {
      if (httpServer) await closeHttpServer(httpServer);
      await inlineWorker?.stop();
      await demoWorker?.stop();
      await pool.end();
    },
  });

  httpServer = app.listen(port, () => {
    console.log(`NomNom API http://localhost:${port}`);
    if (resolveInlineWorkerEnabled()) {
      inlineWorker = startOrderLifecycleWorker({
        pool,
        logger: workerLogger,
        instanceId: workerInstanceId,
        intervalMs: normalizeWorkerIntervalMs(process.env.WORKER_INTERVAL_MS),
        batchSize: orderExpiryBatchSize,
        refundLimit: normalizeRefundBatchSize(process.env.WORKER_REFUND_BATCH_SIZE),
        refundDeadlineMs: normalizeRefundDeadlineMs(process.env.WORKER_REFUND_DEADLINE_MS),
        immediate: true,
        unrefInterval: true,
      });
    } else {
      workerLogger.info(
        { event: 'web.inline_worker_disabled' },
        'inline worker disabled; run the standalone worker (npm run start:worker)',
      );
    }
    demoWorker = startDemoAutoResetWorker();
  });
}

start();
