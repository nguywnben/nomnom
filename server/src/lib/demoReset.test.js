import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('resetDemoDatabase passes its connection to ensureWave5Schema', () => {
  const source = readFileSync(new URL('./demoReset.js', import.meta.url), 'utf8');
  assert.match(source, /ensureWave5Schema\((pool|connection)\)/);
  assert.doesNotMatch(source, /ensureWave5Schema\(\s*\)/);
});
