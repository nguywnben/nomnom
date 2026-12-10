import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { installSignalShutdown } from './gracefulShutdown.js';

function fakeLogger() {
  const events = [];
  const record = (fields) => events.push(fields);
  return { events, info: record, warn: record, error: record };
}

async function waitFor(predicate, tries = 200) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error('condition not met in time');
}

test('first signal runs shutdown steps in order and exits 0', async () => {
  const emitter = new EventEmitter();
  const logger = fakeLogger();
  const exits = [];
  const steps = [];
  const handle = installSignalShutdown({
    emitter,
    logger,
    run: async () => {
      steps.push('worker-stop');
      steps.push('server-close');
      steps.push('pool-end');
    },
    exitFn: (code) => exits.push(code),
  });

  emitter.emit('SIGTERM');
  await waitFor(() => exits.length === 1);

  assert.deepEqual(steps, ['worker-stop', 'server-close', 'pool-end']);
  assert.deepEqual(exits, [0]);
  assert.deepEqual(
    logger.events.map((e) => e.event),
    ['shutdown_started', 'shutdown_completed'],
  );
  assert.equal(handle.shuttingDown, true);
  handle.dispose();
});

test('a failing shutdown step exits 1', async () => {
  const emitter = new EventEmitter();
  const logger = fakeLogger();
  const exits = [];
  const handle = installSignalShutdown({
    emitter,
    logger,
    run: async () => {
      throw new Error('pool end exploded');
    },
    exitFn: (code) => exits.push(code),
  });

  emitter.emit('SIGINT');
  await waitFor(() => exits.length === 1);

  assert.deepEqual(exits, [1]);
  assert.ok(logger.events.some((e) => e.event === 'shutdown_failed' && /pool end/.test(e.error)));
  handle.dispose();
});

test('shutdown timeout exits 1 instead of hanging forever', async () => {
  const emitter = new EventEmitter();
  const logger = fakeLogger();
  const exits = [];
  const handle = installSignalShutdown({
    emitter,
    logger,
    timeoutMs: 30,
    run: () => new Promise(() => {}),
    exitFn: (code) => exits.push(code),
  });

  emitter.emit('SIGTERM');
  await waitFor(() => exits.length === 1);

  assert.deepEqual(exits, [1]);
  assert.ok(logger.events.some((e) => e.event === 'shutdown_timeout'));
  handle.dispose();
});

test('second signal forces exit 1 and suppresses the pending sequence exit', async () => {
  const emitter = new EventEmitter();
  const logger = fakeLogger();
  const exits = [];
  let releaseRun;
  const gate = new Promise((resolve) => {
    releaseRun = resolve;
  });
  const handle = installSignalShutdown({
    emitter,
    logger,
    run: async () => {
      await gate;
    },
    exitFn: (code) => exits.push(code),
  });

  emitter.emit('SIGTERM');
  emitter.emit('SIGINT');
  assert.deepEqual(exits, [1]);
  assert.ok(logger.events.some((e) => e.event === 'shutdown_second_signal'));

  releaseRun();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(exits, [1], 'pending sequence must not exit a second time');
  handle.dispose();
  assert.equal(emitter.listenerCount('SIGTERM'), 0);
});
