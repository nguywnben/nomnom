import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Migration core (Slice 7, PAND-15), shared by the `db:migrate` CLI
 * (server/scripts/migrate.mjs) and demo reset (server/src/lib/demoReset.js)
 * so a demo reload always ends in a fully migrated state.
 *
 * Migrations live in database/migrations/, named YYYYMMDD_<slug>.sql and are
 * applied in filename order. Files ending in _rollback.sql are down-scripts
 * and are never applied. Applied migrations are recorded in the
 * schema_migrations table (filename, checksum, applied_at); a second run is
 * therefore a no-op. Concurrent runs are serialized with a per-database
 * MySQL advisory lock (GET_LOCK is server-global, so the schema name is part
 * of the lock name to avoid unrelated databases blocking each other).
 *
 * Databases that pre-date this runner already match database/nomnom.sql,
 * which reflects every migration up to the cutoff below. Until
 * FIRST_MANAGED_MIGRATION itself is recorded (and an existing core schema
 * is present), every unrecorded file before the cutoff is recorded as
 * baselined WITHOUT being executed — including after a crash mid-baseline,
 * which therefore self-heals on the next run with no manual recovery.
 * FIRST_MANAGED_MIGRATION and later files execute for real. Every
 * runner-managed migration MUST be idempotent (guarded DDL), because MySQL
 * DDL implicitly commits and a failed file may be partially applied.
 *
 * Regenerating database/nomnom.sql (Slice 9): include schema_migrations
 * WITH its rows, or make every migration idempotent first — the pre-runner
 * files are not all idempotent and rely on baselining.
 *
 * Run migrations only via this runner (`npm run db:migrate`), never by
 * piping a file to the mysql CLI: runner-managed files may use
 * CREATE PROCEDURE guards, which need the CREATE ROUTINE privilege (and are
 * unsupported on TiDB; use MySQL 8.4 for migrations there in JS-guarded form).
 */
export const FIRST_MANAGED_MIGRATION = '20261211_boot_ddl_catchup.sql';
export const MIGRATION_LOCK_PREFIX = 'nomnom_db_migrate';
export const MIGRATION_LOCK_TIMEOUT_SECONDS = 30;

/** MySQL lock names are limited to 64 chars; scope the lock to the schema. */
export function migrationLockName(database) {
  const suffix = database ? `:${database}` : '';
  return `${MIGRATION_LOCK_PREFIX}${suffix}`.slice(0, 64);
}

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

  // Until FIRST_MANAGED_MIGRATION is recorded, this database has never
  // completed a runner-managed migration, so every unrecorded pre-runner
  // file must be baselined — never executed. This also self-heals a crash
  // mid-baseline (partial rows recorded): the next run baselines the rest
  // instead of executing non-re-runnable historical SQL.
  if (!applied.has(FIRST_MANAGED_MIGRATION)) {
    if (!hasCoreSchema) {
      throw new Error(
        'Database has no core schema (users table missing) and no completed runner migrations. '
        + 'Import database/nomnom.sql first, then run npm run db:migrate.',
      );
    }
    return {
      baseline: files.filter((filename) => filename < FIRST_MANAGED_MIGRATION && !applied.has(filename)),
      pending: files.filter((filename) => filename >= FIRST_MANAGED_MIGRATION && !applied.has(filename)),
    };
  }

  // Catch-up already recorded: normally every pre-runner file is recorded
  // too. If one is missing (e.g. a tracking row was deleted by hand), still
  // baseline it — pre-runner files must never execute, in any state.
  return {
    baseline: files.filter((filename) => filename < FIRST_MANAGED_MIGRATION && !applied.has(filename)),
    pending: files.filter((filename) => filename >= FIRST_MANAGED_MIGRATION && !applied.has(filename)),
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

export function readMigrationFiles(migrationsDirectory) {
  const names = fs.readdirSync(migrationsDirectory);
  return listMigrationFiles(names).map((filename) => {
    const sql = fs.readFileSync(path.join(migrationsDirectory, filename), 'utf8');
    return { filename, sql, checksum: checksumSql(sql) };
  });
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

async function ensureMigrationsTable(connection) {
  await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename VARCHAR(255) NOT NULL,
    checksum CHAR(64) NOT NULL,
    applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (filename)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

async function recordMigration(connection, { filename, checksum }) {
  await connection.query(
    'INSERT INTO schema_migrations (filename, checksum) VALUES (?, ?)',
    [filename, checksum],
  );
}

/**
 * Apply pending migrations on an existing connection.
 * `strict: true` fails on checksum drift; otherwise drift only warns.
 * Returns { applied: string[], baselined: string[], alreadyApplied: number, drift: string[] }.
 */
export async function runMigrations(connection, { migrationsDirectory, strict = false, logger = console } = {}) {
  const [[databaseRow]] = await connection.query('SELECT DATABASE() AS database_name');
  const lockName = migrationLockName(databaseRow?.database_name ?? undefined);

  const [[lockRow]] = await connection.query('SELECT GET_LOCK(?, ?) AS locked', [
    lockName,
    MIGRATION_LOCK_TIMEOUT_SECONDS,
  ]);
  if (Number(lockRow?.locked ?? 0) !== 1) {
    throw new Error(`Could not acquire migration lock '${lockName}' within ${MIGRATION_LOCK_TIMEOUT_SECONDS}s (another migration may be running).`);
  }

  try {
    // Inside the lock: concurrent first-time migrators cannot race table creation.
    await ensureMigrationsTable(connection);

    const files = readMigrationFiles(migrationsDirectory);
    const byFilename = new Map(files.map((file) => [file.filename, file]));
    const applied = await readAppliedChecksums(connection);
    const drift = findChecksumDrift(files, applied);
    for (const filename of drift) {
      logger.warn(`[migrate] WARNING checksum drift for ${filename} (file changed after it was applied)`);
    }
    if (strict && drift.length > 0) {
      throw new Error(`Checksum drift detected for: ${drift.join(', ')}. Re-running with --strict refuses; investigate or pass without --strict to proceed.`);
    }

    const hasCoreSchema = await tableExists(connection, 'users');
    const plan = planMigrations({
      files: files.map((file) => file.filename),
      appliedChecksums: applied,
      hasCoreSchema,
    });

    const baselined = [];
    if (plan.baseline.length > 0) {
      // Single multi-row INSERT: baselining is all-or-nothing per statement,
      // and planMigrations self-heals any partial state on the next run.
      const placeholders = plan.baseline.map(() => '(?, ?)').join(', ');
      const values = plan.baseline.flatMap((filename) => {
        const file = byFilename.get(filename);
        return [file.filename, file.checksum];
      });
      await connection.query(`INSERT INTO schema_migrations (filename, checksum) VALUES ${placeholders}`, values);
      for (const filename of plan.baseline) {
        baselined.push(filename);
        logger.log(`[migrate] baselined ${filename}`);
      }
    }

    const appliedNow = [];
    for (const filename of plan.pending) {
      const file = byFilename.get(filename);
      logger.log(`[migrate] applying ${filename}`);
      try {
        await connection.query(file.sql);
      } catch (error) {
        logger.error(
          `[migrate] FAILED ${filename}: ${error.message}. `
          + 'Migration was NOT recorded; fix the cause and re-run (migrations must be idempotent).',
        );
        throw error;
      }
      await recordMigration(connection, file);
      appliedNow.push(filename);
    }

    const alreadyApplied = files.length - plan.baseline.length - plan.pending.length;
    logger.log(`[migrate] done: ${appliedNow.length} applied, ${baselined.length} baselined, ${alreadyApplied} already applied.`);
    return { applied: appliedNow, baselined, alreadyApplied, drift };
  } finally {
    await connection.query('SELECT RELEASE_LOCK(?)', [lockName]).catch(() => {});
  }
}

/**
 * Read-only status: no lock, no table creation.
 * Returns { files: [{ filename, state, checksum }], drift: string[] }.
 */
export async function readMigrationStatus(connection, { migrationsDirectory } = {}) {
  const files = readMigrationFiles(migrationsDirectory);
  const applied = await readAppliedChecksums(connection);
  const drift = findChecksumDrift(files, applied);
  return {
    files: files.map((file) => ({
      filename: file.filename,
      checksum: file.checksum,
      state: applied.has(file.filename) ? 'applied' : 'pending',
    })),
    drift,
    hasTrackingTable: applied.size > 0 || (await tableExists(connection, 'schema_migrations')),
  };
}
