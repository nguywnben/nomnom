import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('resetDemoDatabase ends in a migrated state without issuing its own DDL (Slice 7)', () => {
  const source = readFileSync(new URL('./demoReset.js', import.meta.url), 'utf8');
  // Boot-time DDL helpers were folded into database/migrations/. A seed
  // reload can still drop the schema back to dump state, so reset clears
  // runner-managed tracking rows and re-runs the shared migrator core.
  assert.doesNotMatch(source, /ensureWave5Schema/);
  assert.doesNotMatch(source, /\b(CREATE TABLE|ALTER TABLE)\b/);
  assert.match(source, /await connection\.query\(sql\)/);
  assert.match(source, /DELETE FROM schema_migrations WHERE filename >= \?/);
  assert.match(source, /runMigrations\(connection, \{ migrationsDirectory \}\)/);
});
