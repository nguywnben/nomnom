import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveOnceExitCode } from './worker.js';

test('worker --once exit mapping: contention skips clean, failures exit 1', () => {
  // Another worker held the lease: clean skip for cron overlap.
  assert.equal(resolveOnceExitCode({ leased: false, errors: 0 }), 0);
  // Clean single tick.
  assert.equal(resolveOnceExitCode({ leased: true, errors: 0 }), 0);
  // Sweep failures are alertable.
  assert.equal(resolveOnceExitCode({ leased: true, errors: 1 }), 1);
  assert.equal(resolveOnceExitCode({ leased: false, fatal: 'db down', errors: 1 }), 1);
  assert.equal(resolveOnceExitCode(null), 1);
});
