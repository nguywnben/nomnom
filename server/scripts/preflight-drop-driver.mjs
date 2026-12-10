import path from 'node:path';
import { pathToFileURL } from 'node:url';

import 'dotenv/config';
import mysql from 'mysql2/promise';

import { getDirectConnectionConfig } from '../src/db/connectionConfig.js';

/**
 * Pre-flight gate for the Slice 9 (PAND-18) contract migration
 * `20261214_drop_legacy_driver_schema.sql`.
 *
 * The migration drops the legacy driver tables/columns and removes
 * 'driver' from five role ENUMs; dropping or truncating real driver
 * rows would lose data. This script asserts the drop is safe: every
 * affected table/column must contain zero driver references. Objects
 * that are already gone (fresh `database/nomnom.sql` import, or a
 * database that already migrated) count as 0 and are reported absent,
 * so the same script doubles as the post-migration check.
 *
 * Run order for a real database (see docs/RELEASE_RUNBOOK.md section 3):
 *   npm run backup:db
 *   npm run verify:restore
 *   npm run db:preflight-driver-drop   (must pass)
 *   npm run db:migrate
 *
 * Exit code 0 means safe to migrate; 1 means driver rows remain.
 * Pure helpers are exported for scripts/preflight-drop-driver.test.mjs.
 */
export function findDriverBlockers(counts) {
  return Object.entries(counts)
    .filter(([, count]) => count !== null && Number(count) > 0)
    .map(([check, count]) => ({ check, count: Number(count) }));
}

async function tableExists(connection, tableName) {
  const [rows] = await connection.query(
    "SELECT 1 AS found FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1",
    [tableName],
  );
  return rows.length > 0;
}

async function columnExists(connection, tableName, columnName) {
  const [rows] = await connection.query(
    'SELECT 1 AS found FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1',
    [tableName, columnName],
  );
  return rows.length > 0;
}

async function countRows(connection, sql) {
  const [[row]] = await connection.query(sql);
  return Number(Object.values(row)[0]);
}

/**
 * Count driver references per affected object. Absent tables/columns
 * map to null (already dropped), never to a blocker.
 */
export async function collectDriverRowCounts(connection) {
  const counts = {};

  for (const table of ['driver_profiles', 'driver_assignments']) {
    counts[`${table} rows`] = (await tableExists(connection, table))
      ? await countRows(connection, `SELECT COUNT(*) FROM \`${table}\``)
      : null;
  }

  counts['orders.driver_id NOT NULL'] = (await columnExists(connection, 'orders', 'driver_id'))
    ? await countRows(connection, 'SELECT COUNT(*) FROM orders WHERE driver_id IS NOT NULL')
    : null;
  counts['orders.driver_earning <> 0'] = (await columnExists(connection, 'orders', 'driver_earning'))
    ? await countRows(connection, 'SELECT COUNT(*) FROM orders WHERE driver_earning <> 0')
    : null;

  const enumChecks = [
    ["users.primary_role = 'driver'", 'SELECT COUNT(*) FROM users WHERE primary_role = \'driver\''],
    ["user_roles.role = 'driver'", 'SELECT COUNT(*) FROM user_roles WHERE role = \'driver\''],
    ["wallets.owner_type = 'driver'", 'SELECT COUNT(*) FROM wallets WHERE owner_type = \'driver\''],
    ["order_status_logs.changed_by_role = 'driver'", 'SELECT COUNT(*) FROM order_status_logs WHERE changed_by_role = \'driver\''],
    ["orders.cancelled_by_role = 'driver'", 'SELECT COUNT(*) FROM orders WHERE cancelled_by_role = \'driver\''],
  ];
  for (const [label, sql] of enumChecks) {
    counts[label] = await countRows(connection, sql);
  }

  return counts;
}

async function main() {
  const connection = await mysql.createConnection({
    ...getDirectConnectionConfig(),
    charset: 'utf8mb4',
  });
  try {
    const counts = await collectDriverRowCounts(connection);
    for (const [check, count] of Object.entries(counts)) {
      const state = count === null ? 'absent (already dropped)' : count === 0 ? 'ok (0)' : `BLOCKED (${count})`;
      console.log(`[preflight] ${state}  ${check}`);
    }
    const blockers = findDriverBlockers(counts);
    if (blockers.length > 0) {
      console.error(
        `[preflight] Refusing the driver contract migration: ${blockers.length} check(s) still reference driver rows. `
        + 'Resolve or archive that data first, then re-run this gate.',
      );
      process.exitCode = 1;
      return;
    }
    console.log('[preflight] No driver rows remain; safe to run `npm run db:migrate` (backup first).');
  } finally {
    await connection.end();
  }
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`[preflight] ${error.message}`);
    process.exit(1);
  });
}
