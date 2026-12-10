import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { installSignalShutdown } from '../lib/gracefulShutdown.js';
import { createWorkerLogger } from '../lib/workerLog.js';
import {
  ORDER_LIFECYCLE_SWEEPS,
  createOrderLifecycleWorker,
  runWorkerTick,
  workerLockName,
} from './orderLifecycleWorker.js';

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function waitFor(predicate, tries = 300) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 1));
  }
  throw new Error('condition not met in time');
}

function sweepKey(sql) {
  if (sql.includes("status IN ('pending_payment'")) return 'expire';
  if (sql.includes("status = 'delivering'")) return 'delivering';
  if (sql.includes('INTERVAL 10 MINUTE')) return 'placed';
  if (sql.includes('INTERVAL 60 MINUTE')) return 'preparing';
  if (sql.includes('INTERVAL 12 HOUR')) return 'overnight';
  return null;
}

function createFakePool({
  sweepRows = {},
  failOn = null,
  failHeartbeat = false,
  gate = null,
  failConnectionOnCall = null,
  failReleaseLock = false,
  failRollback = false,
} = {}) {
  const state = { holder: null, connections: [], heartbeats: [], lockCalls: [] };
  let nextId = 1;
  let connectionCalls = 0;

  class FakeConnection {
    constructor() {
      this.id = nextId++;
      this.queries = [];
      this.tx = [];
      state.connections.push(this);
    }

    async query(sql, params = []) {
      this.queries.push({ sql, params });
      if (failOn && sql.includes(failOn)) {
        const error = new Error(`boom:${failOn}`);
        error.code = 'ER_FAKE';
        throw error;
      }
      if (sql.includes('SELECT DATABASE()')) return [[{ database_name: 'nomnom' }]];
      if (sql.includes('GET_LOCK')) {
        state.lockCalls.push({ connId: this.id, sql });
        if (state.holder === null || state.holder === this.id) {
          state.holder = this.id;
          return [[{ locked: 1 }]];
        }
        return [[{ locked: 0 }]];
      }
      if (sql.includes('RELEASE_LOCK')) {
        if (failReleaseLock) throw new Error('release lock failed');
        if (state.holder === this.id) state.holder = null;
        return [[{ released: 1 }]];
      }
      if (sql.includes('INSERT INTO worker_leases')) {
        if (failHeartbeat) {
          const error = new Error("Table 'nomnom.worker_leases' doesn't exist");
          error.code = 'ER_NO_SUCH_TABLE';
          throw error;
        }
        state.heartbeats.push({ connId: this.id, params });
        return [[{ affectedRows: 1 }]];
      }
      const key = sweepKey(sql);
      if (key && sql.trimStart().startsWith('SELECT')) {
        if (gate?.key === key) await gate.promise;
        return [sweepRows[key] ?? []];
      }
      return [[]];
    }

    async beginTransaction() {
      this.tx.push('begin');
    }

    async commit() {
      this.tx.push('commit');
    }

    async rollback() {
      this.tx.push('rollback');
      if (failRollback) throw new Error('rollback failed');
    }

    release() {
      this.tx.push('release');
    }

    destroy() {
      this.tx.push('destroy');
    }
  }

  const pool = {
    getConnection: async () => {
      connectionCalls += 1;
      if (failConnectionOnCall === connectionCalls) throw new Error('connection refused');
      return new FakeConnection();
    },
    query: async (sql, params) => new FakeConnection().query(sql, params),
  };
  return { pool, state };
}

function capturingLogger() {
  const lines = [];
  const sink = {
    log: (l) => lines.push(l),
    warn: (l) => lines.push(l),
    error: (l) => lines.push(l),
  };
  return {
    logger: createWorkerLogger({ entryPoint: 'test', instanceId: 'test:1', sink }),
    events: () => lines.map((l) => JSON.parse(l)),
  };
}

function refundStub(summary = { checked: 0, succeeded: 0, failed: 0, stillPending: 0, escalated: 0, errors: [] }) {
  const calls = [];
  const fn = async (args) => {
    calls.push(args);
    return summary;
  };
  fn.calls = calls;
  return fn;
}

function connectionForSweep(state, needle) {
  return state.connections.find((c) => c.queries.some((q) => q.sql.includes(needle)));
}

test('worker lock name is database-scoped and within the MySQL 64-char limit', () => {
  assert.equal(workerLockName('nomnom'), 'nomnom_order_worker:nomnom');
  assert.equal(workerLockName(undefined), 'nomnom_order_worker');
  assert.ok(workerLockName('x'.repeat(200)).length <= 64);
});

test('only one of two concurrent ticks acquires the lease', async () => {
  const gate = deferred();
  const { pool, state } = createFakePool({ gate: { key: 'expire', promise: gate.promise } });
  const { logger } = capturingLogger();
  const reconcile = refundStub();

  const tickA = runWorkerTick({ pool, logger, instanceId: 'a:1', reconcileDueRefundsFn: reconcile });
  await waitFor(() => connectionForSweep(state, 'pending_payment'));

  const resultB = await runWorkerTick({ pool, logger, instanceId: 'b:1', reconcileDueRefundsFn: reconcile });
  assert.equal(resultB.leased, false);
  assert.deepEqual(resultB.sweeps, {});
  assert.equal(reconcile.calls.length, 0, 'contended tick must not run the refund sweep');

  gate.resolve();
  const resultA = await tickA;
  assert.equal(resultA.leased, true);
  assert.equal(resultA.errors, 0);
  for (const sweep of ORDER_LIFECYCLE_SWEEPS) {
    assert.equal(resultA.sweeps[sweep.name].status, 'ok', sweep.name);
  }
  assert.equal(state.holder, null, 'lease released after tick');

  const resultC = await runWorkerTick({ pool, logger, instanceId: 'c:1', reconcileDueRefundsFn: reconcile });
  assert.equal(resultC.leased, true, 'next tick can acquire after release');
});

test('a failing sweep rolls back only itself and the tick continues', async () => {
  const { pool, state } = createFakePool({ failOn: 'INTERVAL 10 MINUTE' });
  const { logger, events } = capturingLogger();
  const reconcile = refundStub({ checked: 1, succeeded: 1, failed: 0, stillPending: 0, escalated: 0, errors: [] });

  const result = await runWorkerTick({ pool, logger, instanceId: 'a:1', reconcileDueRefundsFn: reconcile });

  assert.equal(result.leased, true);
  assert.equal(result.sweeps.expire_unpaid_orders.status, 'ok');
  assert.equal(result.sweeps.auto_complete_delivering.status, 'ok');
  assert.equal(result.sweeps.cancel_unaccepted_placed.status, 'failed');
  assert.equal(result.sweeps.cancel_stale_preparing.status, 'ok');
  assert.equal(result.sweeps.cancel_overnight.status, 'ok');
  assert.equal(result.refund.status, 'ok');
  assert.equal(result.errors, 1);

  const failedConn = connectionForSweep(state, 'INTERVAL 10 MINUTE');
  assert.deepEqual(failedConn.tx, ['begin', 'rollback', 'release']);
  const okConn = connectionForSweep(state, 'pending_payment');
  assert.deepEqual(okConn.tx, ['begin', 'commit', 'release']);
  assert.ok(events().some((e) => e.event === 'worker.sweep_failed' && e.sweep === 'cancel_unaccepted_placed'));
});

test('a failing refund sweep does not roll back completed order sweeps', async () => {
  const { pool, state } = createFakePool();
  const { logger } = capturingLogger();
  const failingReconcile = async () => {
    throw new Error('gateway unreachable');
  };

  const result = await runWorkerTick({ pool, logger, instanceId: 'a:1', reconcileDueRefundsFn: failingReconcile });

  assert.equal(result.refund.status, 'failed');
  assert.equal(result.errors, 1);
  for (const sweep of ORDER_LIFECYCLE_SWEEPS) {
    assert.equal(result.sweeps[sweep.name].status, 'ok', sweep.name);
  }
  const okConn = connectionForSweep(state, 'pending_payment');
  assert.deepEqual(okConn.tx, ['begin', 'commit', 'release']);
});

test('missing worker_leases table degrades heartbeat without failing the tick', async () => {
  const { pool } = createFakePool({ failHeartbeat: true });
  const { logger, events } = capturingLogger();

  const result = await runWorkerTick({ pool, logger, instanceId: 'a:1', reconcileDueRefundsFn: refundStub() });

  assert.equal(result.leased, true);
  assert.equal(result.errors, 0);
  assert.ok(events().some((e) => e.event === 'worker.heartbeat_failed'));
});

test('stop during a tick finishes the in-flight sweep and skips the rest', async () => {
  const gate = deferred();
  const { pool, state } = createFakePool({ gate: { key: 'expire', promise: gate.promise } });
  const { logger } = capturingLogger();
  const reconcile = refundStub();
  let intervalCallback = null;
  const worker = createOrderLifecycleWorker({
    pool,
    logger,
    instanceId: 'a:1',
    reconcileDueRefundsFn: reconcile,
    timers: {
      setInterval: (cb) => {
        intervalCallback = cb;
        return 7;
      },
      clearInterval: () => {},
    },
  });
  worker.start();

  const tickPromise = worker.tickNow();
  // Interval ticks coalesce onto the same in-flight tick.
  intervalCallback();
  assert.equal(worker.tickNow(), tickPromise);
  await waitFor(() => connectionForSweep(state, 'pending_payment'));

  let stopped = false;
  const stopPromise = worker.stop().then(() => {
    stopped = true;
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(stopped, false, 'stop must wait for the in-flight tick');

  gate.resolve();
  const result = await tickPromise;
  await stopPromise;

  assert.equal(result.sweeps.expire_unpaid_orders.status, 'ok', 'in-flight sweep commits atomically');
  assert.equal(result.sweeps.auto_complete_delivering.status, 'skipped');
  assert.equal(result.sweeps.cancel_overnight.status, 'skipped');
  assert.equal(result.refund.status, 'skipped');
  assert.equal(reconcile.calls.length, 0);
  assert.equal(state.holder, null, 'lease released on stop path');
  const expireConn = connectionForSweep(state, 'pending_payment');
  assert.deepEqual(expireConn.tx, ['begin', 'commit', 'release']);

  const after = await worker.tickNow();
  assert.equal(after.skipped, 'stopping');
});

test('loop tick failure is captured instead of rejecting', async () => {
  const { logger, events } = capturingLogger();
  const worker = createOrderLifecycleWorker({
    pool: {
      getConnection: async () => {
        throw new Error('db down');
      },
      query: async () => [[]],
    },
    logger,
    instanceId: 'a:1',
    reconcileDueRefundsFn: refundStub(),
  });

  const result = await worker.tickNow();
  assert.equal(result.fatal, 'db down');
  assert.ok(events().some((e) => e.event === 'worker.tick_failed'));
});

// Mimics the real reconcileDueRefunds loop contract: check shouldStop
// before starting each attempt; the first attempt can be gated to
// simulate an in-flight QueryDR call.
function refundStubWithStop(gate = null) {
  const state = { attemptsStarted: 0 };
  const fn = async ({ shouldStop } = {}) => {
    const summary = { checked: 0, succeeded: 0, failed: 0, stillPending: 0, escalated: 0, errors: [], truncated: false, stoppedEarly: false };
    for (const id of [1, 2, 3]) {
      if (shouldStop?.()) {
        summary.stoppedEarly = true;
        summary.truncated = true;
        break;
      }
      state.attemptsStarted += 1;
      if (gate && state.attemptsStarted === 1) await gate.promise;
      summary.checked += 1;
      summary.stillPending += 1;
      void id;
    }
    return summary;
  };
  fn.state = state;
  return fn;
}

function manualTimers() {
  return {
    setInterval: () => 7,
    clearInterval: () => {},
  };
}

test('stop during the refund sweep starts no new refund attempts', async () => {
  const gate = deferred();
  const { pool, state } = createFakePool();
  const { logger } = capturingLogger();
  const reconcile = refundStubWithStop(gate);
  const worker = createOrderLifecycleWorker({
    pool, logger, instanceId: 'a:1', reconcileDueRefundsFn: reconcile, timers: manualTimers(),
  });
  worker.start();

  const tickPromise = worker.tickNow();
  await waitFor(() => reconcile.state.attemptsStarted === 1);
  const stopPromise = worker.stop();
  gate.resolve();
  const result = await tickPromise;
  await stopPromise;

  assert.equal(reconcile.state.attemptsStarted, 1);
  assert.equal(result.refund.status, 'ok');
  assert.equal(result.refund.summary.stoppedEarly, true);
  assert.equal(result.stoppedEarly, true, 'tick result propagates refund stoppedEarly');
  assert.equal(state.holder, null, 'lease released after refund-sweep stop');
});

test('SIGTERM during the refund sweep exits 0 within the shutdown budget', async () => {
  const gate = deferred();
  const { pool, state } = createFakePool();
  const { logger } = capturingLogger();
  const reconcile = refundStubWithStop(gate);
  const worker = createOrderLifecycleWorker({
    pool, logger, instanceId: 'a:1', reconcileDueRefundsFn: reconcile, timers: manualTimers(),
  });
  worker.start();

  const emitter = new EventEmitter();
  const shutdownEvents = [];
  const exits = [];
  const shutdown = installSignalShutdown({
    emitter,
    logger: { info: (f) => shutdownEvents.push(f), warn: (f) => shutdownEvents.push(f), error: (f) => shutdownEvents.push(f) },
    timeoutMs: 5_000,
    run: async () => {
      await worker.stop();
    },
    exitFn: (code) => exits.push(code),
  });

  const tickPromise = worker.tickNow();
  await waitFor(() => reconcile.state.attemptsStarted === 1);
  emitter.emit('SIGTERM');
  gate.resolve();
  await tickPromise;
  await waitFor(() => exits.length === 1);

  assert.deepEqual(exits, [0], 'clean exit, not shutdown_timeout');
  assert.ok(shutdownEvents.some((e) => e.event === 'shutdown_completed'));
  assert.equal(reconcile.state.attemptsStarted, 1);
  assert.equal(state.holder, null);
  shutdown.dispose();
});

test('mid-tick connection failure marks one sweep failed and continues', async () => {
  // getConnection calls: 1=lease, 2=expire sweep, 3=delivering sweep (fails).
  const { pool } = createFakePool({ failConnectionOnCall: 3 });
  const { logger } = capturingLogger();
  const reconcile = refundStub();

  const result = await runWorkerTick({ pool, logger, instanceId: 'a:1', reconcileDueRefundsFn: reconcile });

  assert.equal(result.sweeps.expire_unpaid_orders.status, 'ok');
  assert.equal(result.sweeps.auto_complete_delivering.status, 'failed');
  assert.equal(result.sweeps.cancel_unaccepted_placed.status, 'ok');
  assert.equal(result.sweeps.cancel_overnight.status, 'ok');
  assert.equal(result.refund.status, 'ok');
  assert.equal(reconcile.calls.length, 1);
});

test('failed lease release destroys the lease connection instead of pooling it', async () => {
  const { pool, state } = createFakePool({ failReleaseLock: true });
  const { logger, events } = capturingLogger();

  const result = await runWorkerTick({ pool, logger, instanceId: 'a:1', reconcileDueRefundsFn: refundStub() });

  assert.equal(result.leased, true);
  const leaseConn = state.connections.find((c) => c.queries.some((q) => q.sql.includes('RELEASE_LOCK')));
  assert.ok(leaseConn.tx.includes('destroy'), 'lease connection destroyed');
  assert.ok(!leaseConn.tx.includes('release'), 'locked session not returned to pool');
  assert.ok(events().some((e) => e.event === 'worker.lease_release_failed'));
});

test('failed sweep rollback destroys the sweep connection', async () => {
  const { pool, state } = createFakePool({ failOn: 'INTERVAL 10 MINUTE', failRollback: true });
  const { logger } = capturingLogger();

  const result = await runWorkerTick({ pool, logger, instanceId: 'a:1', reconcileDueRefundsFn: refundStub() });

  assert.equal(result.sweeps.cancel_unaccepted_placed.status, 'failed');
  const conn = connectionForSweep(state, 'INTERVAL 10 MINUTE');
  assert.deepEqual(conn.tx, ['begin', 'rollback', 'destroy']);
});
