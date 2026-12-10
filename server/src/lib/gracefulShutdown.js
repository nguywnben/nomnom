/**
 * Graceful SIGTERM/SIGINT shutdown shared by the web process and the
 * standalone worker (Slice 8, PAND-19).
 *
 * Sequence contract (caller's `run`): stop accepting/starting new work,
 * stop the worker loop and await any in-flight tick (the in-flight sweep
 * commits or rolls back as one transaction — never half-applied), close
 * the HTTP server, then end the pool. This helper bounds the whole
 * sequence with `timeoutMs`: on timeout or error it logs and exits 1 so
 * an orchestrator does not wait forever on a wedged process. A second
 * signal during shutdown forces an immediate exit 1.
 *
 * `exitFn` and the emitter are injectable for tests; production defaults
 * are `process.exit` and `process`.
 */
export async function shutdownWithTimeout({ signal = 'SIGTERM', timeoutMs = 15_000, logger, run, exitFn }) {
  const log = logger ?? { info() {}, warn() {}, error() {} };
  log.info({ event: 'shutdown_started', signal, timeoutMs }, 'graceful shutdown started');

  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), Math.max(0, Number(timeoutMs) || 0));
    timer.unref?.();
  });

  let code = 0;
  try {
    const outcome = await Promise.race([
      Promise.resolve()
        .then(() => run())
        .then(
          () => 'done',
          (error) => ({ error }),
        ),
      timeout,
    ]);
    if (outcome === 'timeout') {
      code = 1;
      log.error({ event: 'shutdown_timeout', signal, timeoutMs }, 'graceful shutdown timed out; exiting');
    } else if (outcome && typeof outcome === 'object' && outcome.error) {
      code = 1;
      log.error(
        { event: 'shutdown_failed', signal, error: outcome.error?.message ?? String(outcome.error) },
        'graceful shutdown step failed; exiting',
      );
    } else {
      log.info({ event: 'shutdown_completed', signal }, 'graceful shutdown completed');
    }
  } finally {
    if (timer) clearTimeout(timer);
  }

  exitFn?.(code);
  return code;
}

export function installSignalShutdown({
  emitter = process,
  signals = ['SIGTERM', 'SIGINT'],
  timeoutMs = 15_000,
  logger,
  run,
  exitFn = (code) => process.exit(code),
} = {}) {
  const log = logger ?? { info() {}, warn() {}, error() {} };
  let shuttingDown = false;
  let forced = false;
  let disposed = false;

  // Once a second signal forces exit, the still-pending first sequence
  // must not call exitFn again when it eventually settles (in production
  // the process is already gone; this keeps the contract single-exit).
  const guardedExitFn = (code) => {
    if (!forced) exitFn(code);
  };

  const handlers = new Map();
  for (const signal of signals) {
    const handler = () => {
      if (disposed) return;
      if (shuttingDown) {
        forced = true;
        log.warn({ event: 'shutdown_second_signal', signal }, 'second signal received; forcing exit');
        exitFn(1);
        return;
      }
      shuttingDown = true;
      void shutdownWithTimeout({ signal, timeoutMs, logger: log, run, exitFn: guardedExitFn });
    };
    handlers.set(signal, handler);
    emitter.on(signal, handler);
  }

  return {
    get shuttingDown() {
      return shuttingDown;
    },
    dispose() {
      disposed = true;
      for (const [signal, handler] of handlers) {
        emitter.off?.(signal, handler) ?? emitter.removeListener?.(signal, handler);
      }
      handlers.clear();
    },
  };
}
