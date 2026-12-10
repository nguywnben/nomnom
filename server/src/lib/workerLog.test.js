import assert from 'node:assert/strict';
import test from 'node:test';

import { createWorkerLogger } from './workerLog.js';

function capturingSink() {
  const lines = [];
  return {
    lines,
    parsed() {
      return lines.map((line) => JSON.parse(line));
    },
    sink: {
      log(line) {
        lines.push(line);
      },
      warn(line) {
        lines.push(line);
      },
      error(line) {
        lines.push(line);
      },
    },
  };
}

test('worker logger emits one structured JSON line with entry point and instance', () => {
  const { sink, parsed } = capturingSink();
  const logger = createWorkerLogger({ entryPoint: 'standalone-worker', instanceId: 'host:42', sink });

  logger.info({ event: 'worker.tick_started', tickId: 't-1' }, 'tick started');

  const [line] = parsed();
  assert.equal(line.event, 'worker.tick_started');
  assert.equal(line.tickId, 't-1');
  assert.equal(line.entryPoint, 'standalone-worker');
  assert.equal(line.instanceId, 'host:42');
  assert.equal(line.level, 'info');
  assert.equal(line.msg, 'tick started');
  assert.ok(line.ts);
});

test('worker logger drops secret-shaped fields and child loggers inherit fields', () => {
  const { sink, parsed } = capturingSink();
  const logger = createWorkerLogger({ entryPoint: 'web-inline-worker', sink }).child({ tickId: 't-9' });

  logger.warn({ event: 'worker.sweep_failed', sweep: 'x', token: 'abc', authorization: 'Bearer z' }, 'failed');

  const [line] = parsed();
  assert.equal(line.tickId, 't-9');
  assert.equal(line.sweep, 'x');
  assert.equal('token' in line, false);
  assert.equal('authorization' in line, false);
  assert.equal(line.level, 'warn');
});
