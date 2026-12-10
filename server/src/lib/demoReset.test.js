import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('resetDemoDatabase issues no DDL after loading the seed dump (Slice 7)', () => {
  const source = readFileSync(new URL('./demoReset.js', import.meta.url), 'utf8');
  // Boot-time DDL helpers were folded into database/migrations/; the demo
  // reset reloads the canonical dump, which already contains the full schema.
  assert.doesNotMatch(source, /ensureWave5Schema/);
  assert.doesNotMatch(source, /\b(CREATE TABLE|ALTER TABLE)\b/);
  assert.match(source, /await connection\.query\(sql\)/);
});
