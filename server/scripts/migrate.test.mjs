import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FIRST_MANAGED_MIGRATION,
  checksumSql,
  findChecksumDrift,
  isRollbackFilename,
  listMigrationFiles,
  migrationLockName,
  planMigrations,
} from './migrate.mjs';

test('listMigrationFiles excludes rollback and non-SQL files and sorts', () => {
  const files = listMigrationFiles([
    '20261211_boot_ddl_catchup.sql',
    '20261211_boot_ddl_catchup_rollback.sql',
    '20260711_wave4_foundation.sql',
    '20260711_wave4_foundation_rollback.sql',
    'README.md',
  ]);
  assert.deepEqual(files, ['20260711_wave4_foundation.sql', '20261211_boot_ddl_catchup.sql']);
});

test('isRollbackFilename matches only _rollback.sql files', () => {
  assert.equal(isRollbackFilename('20260831_reconcile_demo_finance_rollback.sql'), true);
  assert.equal(isRollbackFilename('20260831_reconcile_demo_finance.sql'), false);
});

test('first run on an existing database baselines pre-runner files only', () => {
  const files = [
    '20260711_wave4_foundation.sql',
    '20261210_payment_concurrency.sql',
    FIRST_MANAGED_MIGRATION,
    '20261212_future_slice.sql',
  ];
  const plan = planMigrations({ files, appliedChecksums: new Map(), hasCoreSchema: true });
  assert.deepEqual(plan.baseline, ['20260711_wave4_foundation.sql', '20261210_payment_concurrency.sql']);
  assert.deepEqual(plan.pending, [FIRST_MANAGED_MIGRATION, '20261212_future_slice.sql']);
});

test('partially recorded baseline self-heals: remaining pre-runner files baseline, never execute', () => {
  // Auditor wedge scenario: crash mid-baseline left one pre-runner row
  // recorded and the catch-up missing. The next run must baseline the
  // remaining pre-runner files instead of executing them.
  const files = [
    '20260711_wave4_foundation.sql',
    '20261210_payment_concurrency.sql',
    FIRST_MANAGED_MIGRATION,
    '20261212_future.sql',
  ];
  const applied = new Map([['20260711_wave4_foundation.sql', 'a'.repeat(64)]]);
  const plan = planMigrations({ files, appliedChecksums: applied, hasCoreSchema: true });
  assert.deepEqual(plan.baseline, ['20261210_payment_concurrency.sql']);
  assert.deepEqual(plan.pending, [FIRST_MANAGED_MIGRATION, '20261212_future.sql']);
  assert.ok(!plan.pending.includes('20261210_payment_concurrency.sql'));
});

test('missing pre-runner row after catch-up still baselines, never executes (defense in depth)', () => {
  const files = [
    '20260711_wave4_foundation.sql',
    '20261210_payment_concurrency.sql',
    FIRST_MANAGED_MIGRATION,
  ];
  const applied = new Map([
    ['20260711_wave4_foundation.sql', 'a'.repeat(64)],
    [FIRST_MANAGED_MIGRATION, 'b'.repeat(64)],
  ]);
  const plan = planMigrations({ files, appliedChecksums: applied, hasCoreSchema: true });
  assert.deepEqual(plan.baseline, ['20261210_payment_concurrency.sql']);
  assert.deepEqual(plan.pending, []);
});

test('partial baseline without core schema still fails fast', () => {
  const applied = new Map([['20260711_wave4_foundation.sql', 'a'.repeat(64)]]);
  assert.throws(
    () => planMigrations({ files: [FIRST_MANAGED_MIGRATION], appliedChecksums: applied, hasCoreSchema: false }),
    /Import database\/nomnom\.sql first/,
  );
});

test('first run without core schema fails with an actionable message', () => {
  assert.throws(
    () => planMigrations({ files: [FIRST_MANAGED_MIGRATION], appliedChecksums: new Map(), hasCoreSchema: false }),
    /Import database\/nomnom\.sql first/,
  );
});

test('second run is a no-op when every file is recorded', () => {
  const files = ['20260711_wave4_foundation.sql', FIRST_MANAGED_MIGRATION];
  const applied = new Map(files.map((filename) => [filename, checksumSql(`sql:${filename}`)]));
  const plan = planMigrations({ files, appliedChecksums: applied, hasCoreSchema: true });
  assert.deepEqual(plan.baseline, []);
  assert.deepEqual(plan.pending, []);
});

test('only unrecorded files are pending after baselining', () => {
  const files = ['20260711_wave4_foundation.sql', FIRST_MANAGED_MIGRATION, '20261212_future_slice.sql'];
  const applied = new Map([
    ['20260711_wave4_foundation.sql', 'a'.repeat(64)],
    [FIRST_MANAGED_MIGRATION, 'b'.repeat(64)],
  ]);
  const plan = planMigrations({ files, appliedChecksums: applied, hasCoreSchema: true });
  assert.deepEqual(plan.pending, ['20261212_future_slice.sql']);
});

test('checksumSql is stable and content-sensitive', () => {
  assert.equal(checksumSql('ALTER TABLE t ADD COLUMN c INT;'), checksumSql('ALTER TABLE t ADD COLUMN c INT;'));
  assert.notEqual(checksumSql('SELECT 1;'), checksumSql('SELECT 2;'));
  assert.match(checksumSql('SELECT 1;'), /^[a-f0-9]{64}$/);
});

test('migrationLockName scopes the lock to the database and fits 64 chars', () => {
  assert.equal(migrationLockName('nomnom'), 'nomnom_db_migrate:nomnom');
  assert.equal(migrationLockName(undefined), 'nomnom_db_migrate');
  assert.equal(migrationLockName('x'.repeat(100)).length, 64);
  assert.notEqual(migrationLockName('staging'), migrationLockName('production'));
});

test('findChecksumDrift reports edited applied migrations only', () => {
  const files = [
    { filename: 'a.sql', checksum: checksumSql('one') },
    { filename: 'b.sql', checksum: checksumSql('two-edited') },
    { filename: 'c.sql', checksum: checksumSql('three') },
  ];
  const applied = new Map([
    ['a.sql', checksumSql('one')],
    ['b.sql', checksumSql('two')],
  ]);
  assert.deepEqual(findChecksumDrift(files, applied), ['b.sql']);
});
