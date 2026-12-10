/**
 * Pure env parsing for the order-lifecycle worker (Slice 8, PAND-19).
 * Kept free of I/O so every default/clamp is unit-testable.
 */

export function isProductionEnv(env = process.env) {
  const nodeEnv = String(env?.NODE_ENV ?? '').trim().toLowerCase();
  return nodeEnv === 'production' || nodeEnv === 'prod';
}

/**
 * Whether the web process runs the sweeps inline.
 * Explicit `ENABLE_INLINE_WORKER=true|false` always wins. Unset defaults
 * to `false` in production (a standalone worker process is expected;
 * see docs/RELEASE_RUNBOOK.md) and `true` elsewhere, preserving the
 * local-development experience of a single `npm run dev` process.
 */
export function resolveInlineWorkerEnabled(env = process.env) {
  const raw = String(env?.ENABLE_INLINE_WORKER ?? '').trim().toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return !isProductionEnv(env);
}

function parseBoundedInt(value, { fallback, min, max }) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export const DEFAULT_WORKER_INTERVAL_MS = 60_000;
export const DEFAULT_REFUND_BATCH_SIZE = 20;
export const DEFAULT_REFUND_DEADLINE_MS = 45_000;

/** Tick cadence: at least 250ms (smoke tests) and at most one hour. */
export function normalizeWorkerIntervalMs(value, fallback = DEFAULT_WORKER_INTERVAL_MS) {
  const safeFallback = Number.isInteger(fallback)
    ? Math.min(3_600_000, Math.max(250, fallback))
    : DEFAULT_WORKER_INTERVAL_MS;
  return parseBoundedInt(value, { fallback: safeFallback, min: 250, max: 3_600_000 });
}

/** Refund reconciliation batch per tick (reconcileDueRefunds caps at 100). */
export function normalizeRefundBatchSize(value) {
  return parseBoundedInt(value, { fallback: DEFAULT_REFUND_BATCH_SIZE, min: 1, max: 100 });
}

/**
 * Wall-clock budget for STARTING new refund attempts in one tick.
 * `0` is valid and means "start none this tick" (sweep effectively off).
 */
export function normalizeRefundDeadlineMs(value) {
  return parseBoundedInt(value, { fallback: DEFAULT_REFUND_DEADLINE_MS, min: 0, max: 300_000 });
}

export function normalizeShutdownTimeoutMs(value, fallback = 15_000) {
  // Minimum 1000ms: a zero/negative budget would make every shutdown an
  // immediate timeout (exit 1) even when stop itself is instant.
  const safeFallback = Number.isInteger(fallback) ? Math.min(120_000, Math.max(1_000, fallback)) : 15_000;
  return parseBoundedInt(value, { fallback: safeFallback, min: 1_000, max: 120_000 });
}
