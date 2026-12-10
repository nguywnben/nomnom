/**
 * Standalone order-lifecycle + refund-reconciliation worker entrypoint
 * (Slice 8, PAND-19). Run as its own process/service:
 *
 *   npm run start:worker          # loop: tick now, then every WORKER_INTERVAL_MS
 *   npm run worker:once           # one tick, then exit (cron/smoke)
 *
 * Deploy alongside the web process with the same database env. In
 * production the web process does NOT run these sweeps inline
 * (ENABLE_INLINE_WORKER defaults false; see resolveInlineWorkerEnabled).
 * Running more than one worker replica is safe: a MySQL advisory lock
 * admits exactly one tick at a time. Run `npm run db:migrate` first so
 * the `worker_leases` heartbeat table exists.
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { hostname } from 'node:os';

import 'dotenv/config';

import pool, { verifyDbConnection } from './db/pool.js';
import { installSignalShutdown } from './lib/gracefulShutdown.js';
import { assertRequiredSchema } from './lib/schemaCheck.js';
import {
  normalizeRefundBatchSize,
  normalizeRefundDeadlineMs,
  normalizeShutdownTimeoutMs,
  normalizeWorkerIntervalMs,
} from './lib/workerConfig.js';
import { normalizeWorkerBatchSize } from './lib/workerBatch.js';
import { createWorkerLogger, defaultInstanceId } from './lib/workerLog.js';
import { createOrderLifecycleWorker, startOrderLifecycleWorker } from './workers/orderLifecycleWorker.js';

export const WORKER_ENTRY_POINT = 'standalone-worker';

export function workerOptionsFromEnv(env = process.env) {
  return {
    intervalMs: normalizeWorkerIntervalMs(env.WORKER_INTERVAL_MS),
    batchSize: normalizeWorkerBatchSize(env.ORDER_EXPIRY_BATCH_SIZE),
    refundLimit: normalizeRefundBatchSize(env.WORKER_REFUND_BATCH_SIZE),
    refundDeadlineMs: normalizeRefundDeadlineMs(env.WORKER_REFUND_DEADLINE_MS),
    shutdownTimeoutMs: normalizeShutdownTimeoutMs(env.SHUTDOWN_TIMEOUT_MS),
  };
}

/**
 * `--once` exit mapping: a contended tick (another worker held the
 * lease) is a clean skip (0); any sweep failure or a fatal tick error
 * is 1 so cron/alerting can surface it.
 */
export function resolveOnceExitCode(result) {
  if (!result || result.fatal) return 1;
  return result.errors > 0 ? 1 : 0;
}

// mysql2 pool.end() settles fulfilled+rejected when called concurrently
// twice (signal path racing main), so share one end promise everywhere.
let poolEndPromise = null;
function endPoolOnce() {
  poolEndPromise ??= pool.end().catch(() => {});
  return poolEndPromise;
}

async function main() {
  const instanceId = defaultInstanceId(hostname());
  const logger = createWorkerLogger({ entryPoint: WORKER_ENTRY_POINT, instanceId });
  const options = workerOptionsFromEnv();
  const once = process.argv.includes('--once');

  try {
    await verifyDbConnection();
    await assertRequiredSchema(pool);
  } catch (error) {
    logger.error(
      { event: 'worker.fatal_startup', error: error?.message ?? String(error) },
      'worker cannot reach a migrated database; run npm run db:migrate',
    );
    await endPoolOnce();
    process.exit(1);
  }

  if (once) {
    const handle = createOrderLifecycleWorker({
      pool,
      logger,
      instanceId,
      intervalMs: options.intervalMs,
      batchSize: options.batchSize,
      refundLimit: options.refundLimit,
      refundDeadlineMs: options.refundDeadlineMs,
      immediate: false,
    });
    // `--once` gets the same graceful signal handling as loop mode:
    // SIGTERM finishes the in-flight sweep, stops starting new refund
    // attempts, releases the lease, and exits 0 (1 on timeout/failure).
    installSignalShutdown({
      logger,
      timeoutMs: options.shutdownTimeoutMs,
      run: async () => {
        await handle.stop();
        await endPoolOnce();
      },
    });
    const result = await handle.tickNow();
    logger.info(
      {
        event: 'worker.once_completed',
        leased: result.leased,
        errors: result.errors,
        fatal: result.fatal ?? null,
        refundStatus: result.refund?.status ?? null,
      },
      'single worker tick completed',
    );
    await endPoolOnce();
    process.exitCode = resolveOnceExitCode(result);
    return;
  }

  const handle = startOrderLifecycleWorker({
    pool,
    logger,
    instanceId,
    intervalMs: options.intervalMs,
    batchSize: options.batchSize,
    refundLimit: options.refundLimit,
    refundDeadlineMs: options.refundDeadlineMs,
    immediate: true,
  });

  installSignalShutdown({
    logger,
    timeoutMs: options.shutdownTimeoutMs,
    run: async () => {
      await handle.stop();
      await endPoolOnce();
    },
  });
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((error) => {
    console.error(JSON.stringify({ event: 'worker.fatal_startup', error: error?.message ?? String(error) }));
    process.exit(1);
  });
}
