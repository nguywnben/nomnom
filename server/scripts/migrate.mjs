import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import 'dotenv/config';
import mysql from 'mysql2/promise';

import { getDirectConnectionConfig } from '../src/db/connectionConfig.js';
import {
  FIRST_MANAGED_MIGRATION,
  MIGRATION_LOCK_PREFIX,
  MIGRATION_LOCK_TIMEOUT_SECONDS,
  checksumSql,
  findChecksumDrift,
  isRollbackFilename,
  listMigrationFiles,
  migrationLockName,
  planMigrations,
  readMigrationStatus,
  runMigrations,
} from '../src/lib/migrator.js';

// Re-exported for scripts/migrate.test.mjs and external callers.
export {
  FIRST_MANAGED_MIGRATION,
  MIGRATION_LOCK_PREFIX,
  MIGRATION_LOCK_TIMEOUT_SECONDS,
  checksumSql,
  findChecksumDrift,
  isRollbackFilename,
  listMigrationFiles,
  migrationLockName,
  planMigrations,
};

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const migrationsDirectory =
  process.env.MIGRATION_DIR?.trim() || path.join(repositoryRoot, 'database', 'migrations');

async function runStatus(connection) {
  const { files, drift, hasTrackingTable } = await readMigrationStatus(connection, { migrationsDirectory });

  if (!hasTrackingTable) {
    console.log('[migrate] schema_migrations is empty; first db:migrate run will baseline pre-runner files.');
  }
  for (const file of files) {
    console.log(`[migrate] ${file.state}  ${file.filename}`);
  }
  for (const filename of drift) {
    console.warn(`[migrate] WARNING checksum drift for ${filename} (file changed after it was applied)`);
  }
  const pending = files.filter((file) => file.state === 'pending').length;
  console.log(`[migrate] ${files.length} migration(s), ${pending} pending, ${drift.length} drifted`);
  if (drift.length > 0) {
    // Non-zero so CI catches edited historical migrations.
    process.exitCode = 1;
  }
}

async function main() {
  const statusOnly = process.argv.includes('--status');
  const strict = process.argv.includes('--strict');
  const connection = await mysql.createConnection({
    ...getDirectConnectionConfig(),
    charset: 'utf8mb4',
    multipleStatements: true,
  });
  try {
    if (statusOnly) {
      await runStatus(connection);
    } else {
      await runMigrations(connection, { migrationsDirectory, strict });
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
