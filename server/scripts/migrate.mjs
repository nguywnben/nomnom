import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import 'dotenv/config';
import mysql from 'mysql2/promise';

import { getDirectConnectionConfig } from '../src/lib/demoReset.js';

/**
 * Versioned SQL migration runner (Slice 7, PAND-15).
 *
 * Migrations live in database/migrations/, named YYYYMMDD_<slug>.sql and are
 * applied in filename order. Files ending in _rollback.sql are down-scripts
 * and are never applied. Applied migrations are recorded in the
 * schema_migrations table (filename, checksum, applied_at); a second run is
 * therefore a no-op. Concurrent runs are serialized with the MySQL advisory
 * lock GET_LOCK('nomnom_db_migrate', 30).
 *
 * Databases that pre-date this runner already match database/nomnom.sql,
 * which reflects every migration up to the cutoff below. On first run with
 * an empty schema_migrations table (and an existing core schema), files
 * before FIRST_MANAGED_MIGRATION are recorded as baselined WITHOUT being
 * executed; FIRST_MANAGED_MIGRATION and later files execute for real. Every
 * runner-managed migration MUST be idempotent (guarded DDL), because MySQL
 * DDL implicitly commits and a failed file may be partially applied.
 *
 * Fresh-install flow: import database/nomnom.sql, then run db:migrate.
 */
export const FIRST_MANAGED_MIGRATION = '20261211_boot_ddl_catchup.sql';
export const MIGRATION_LOCK_NAME = 'nomnom_db_migrate';
export const MIGRATION_LOCK_TIMEOUT_SECONDS = 30;

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const migrationsDirectory =
  process.env.MIGRATION_DIR?.trim() || path.join(repositoryRoot, 'database', 'migrations');

export function isRollbackFilename(filename) {
  return filename.endsWith('_rollback.sql');
}

/** Forward migrations only (no *_rollback.sql), sorted by filename. */
export function listMigrationFiles(filenames) {
  return filenames
    .filter((name) => name.endsWith('.sql') && !isRollbackFilename(name))
    .sort();
}

export function checksumSql(sql) {
  return createHash('sha256').update(sql).digest('hex');
}

/**
 * Pure planning: decide which files to baseline (record without executing)
 * and which to execute, given the checksums already recorded in
 * schema_migrations (Map<filename, checksum>).
 */
export function planMigrations({ files, appliedChecksums, hasCoreSchema }) {
  const applied = appliedChecksums ?? new Map();

  if (applied.size === 0) {
    if (!hasCoreSchema) {
      throw new Error(
        'Database has no core schema (users table missing) and no schema_migrations rows. '
        + 'Import database/nomnom.sql first, then run npm run db:migrate.',
      );
    }
    return {
      baseline: files.filter((filename) => filename < FIRST_MANAGED_MIGRATION),
      pending: files.filter((filename) => filename >= FIRST_MANAGED_MIGRATION),
    };
  }

  return {
    baseline: [],
    pending: files.filter((filename) => !applied.has(filename)),
  };
}

/** Filenames whose recorded checksum no longer matches the file on disk. */
export function findChecksumDrift(filesWithChecksums, appliedChecksums) {
  const drift = [];
  for (const { filename, checksum } of filesWithChecksums) {
    const recorded = appliedChecksums.get(filename);
    if (recorded !== undefined && recorded !== checksum) drift.push(filename);
  }
  return drift;
}

async function readMigrationFiles() {
  const names = fs.readdirSync(migrationsDirectory);
  return listMigrationFiles(names).map((filename) => {
    const sql = fs.readFileSync(path.join(migrationsDirectory, filename), 'utf8');
    return { filename, sql, checksum: checksumSql(sql) };
  });
}

async function ensureMigrationsTable(connection) {
  await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename VARCHAR(255) NOT NULL,
    checksum CHAR(64) NOT NULL,
    applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (filename)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

async function tableExists(connection, tableName) {
  const [rows] = await connection.query(
    "SELECT 1 AS found FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1",
    [tableName],
  );
  return rows.length > 0;
}

async function readAppliedChecksums(connection) {
  if (!(await tableExists(connection, 'schema_migrations'))) return new Map();
  const [rows] = await connection.query('SELECT filename, checksum FROM schema_migrations ORDER BY filename');
  return new Map(rows.map((row) => [row.filename, row.checksum]));
}

async function recordMigration(connection, { filename, checksum }) {
  await connection.query(
    'INSERT INTO schema_migrations (filename, checksum) VALUES (?, ?)',
    [filename, checksum],
  );
}

async function runStatus(connection) {
  const files = await readMigrationFiles();
  const applied = await readAppliedChecksums(connection);
  const drift = findChecksumDrift(files, applied);

  if (applied.size === 0) {
    console.log('[migrate] schema_migrations is empty; first db:migrate run will baseline pre-runner files.');
  }
  for (const file of files) {
    const state = applied.has(file.filename) ? 'applied' : 'pending';
    console.log(`[migrate] ${state}  ${file.filename}`);
  }
  for (const filename of drift) {
    console.warn(`[migrate] WARNING checksum drift for ${filename} (file changed after it was applied)`);
  }
  const pending = files.filter((file) => !applied.has(file.filename)).length;
  console.log(`[migrate] ${files.length} migration(s), ${pending} pending, ${drift.length} drifted`);
}

async function runMigrate(connection) {
  await ensureMigrationsTable(connection);

  const [[lockRow]] = await connection.query('SELECT GET_LOCK(?, ?) AS locked', [
    MIGRATION_LOCK_NAME,
    MIGRATION_LOCK_TIMEOUT_SECONDS,
  ]);
  if (Number(lockRow?.locked ?? 0) !== 1) {
    throw new Error(`Could not acquire migration lock '${MIGRATION_LOCK_NAME}' within ${MIGRATION_LOCK_TIMEOUT_SECONDS}s (another migration may be running).`);
  }

  try {
    const files = await readMigrationFiles();
    const byFilename = new Map(files.map((file) => [file.filename, file]));
    const applied = await readAppliedChecksums(connection);
    const hasCoreSchema = await tableExists(connection, 'users');
    const plan = planMigrations({
      files: files.map((file) => file.filename),
      appliedChecksums: applied,
      hasCoreSchema,
    });

    for (const filename of plan.baseline) {
      await recordMigration(connection, byFilename.get(filename));
      console.log(`[migrate] baselined ${filename}`);
    }

    let appliedCount = 0;
    for (const filename of plan.pending) {
      const file = byFilename.get(filename);
      console.log(`[migrate] applying ${filename}`);
      try {
        await connection.query(file.sql);
      } catch (error) {
        console.error(`[migrate] FAILED ${filename}: ${error.message}`);
        console.error('[migrate] Migration was NOT recorded. Fix the cause and re-run npm run db:migrate (migrations must be idempotent).');
        throw error;
      }
      await recordMigration(connection, file);
      appliedCount += 1;
    }

    const skipped = files.length - plan.baseline.length - plan.pending.length;
    console.log(
      `[migrate] done: ${appliedCount} applied, ${plan.baseline.length} baselined, ${skipped} already applied.`,
    );
  } finally {
    await connection.query('SELECT RELEASE_LOCK(?)', [MIGRATION_LOCK_NAME]).catch(() => {});
  }
}

async function main() {
  const statusOnly = process.argv.includes('--status');
  const connection = await mysql.createConnection({
    ...getDirectConnectionConfig(),
    charset: 'utf8mb4',
    multipleStatements: true,
  });
  try {
    if (statusOnly) {
      await runStatus(connection);
    } else {
      await runMigrate(connection);
    }
  } finally {
    await connection.end();
  }
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`[migrate] ${error.message}`);
    process.exit(1);
  });
}
