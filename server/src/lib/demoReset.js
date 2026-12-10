import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { getDirectConnectionConfig } from '../db/connectionConfig.js';
import { FIRST_MANAGED_MIGRATION, runMigrations } from './migrator.js';

export { getDirectConnectionConfig } from '../db/connectionConfig.js';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const backupDirectory = path.join(repositoryRoot, 'backups');
const fallbackSqlPath = path.join(repositoryRoot, 'database', 'nomnom.sql');
const migrationsDirectory = path.join(repositoryRoot, 'database', 'migrations');

let lastResetTimestamp = null;
let isResetting = false;

export function resolveGoldenSeedPath() {
  if (fs.existsSync(backupDirectory)) {
    const backups = fs.readdirSync(backupDirectory)
      .filter((name) => /^nomnom-\d{8}T\d{6}Z\.sql$/.test(name))
      .sort();
    if (backups.length > 0) {
      return path.join(backupDirectory, backups.at(-1));
    }
  }

  if (fs.existsSync(fallbackSqlPath)) {
    return fallbackSqlPath;
  }

  throw new Error('Không tìm thấy file backup hoặc seed SQL để khôi phục dữ liệu mẫu.');
}

export function getDemoResetStatus() {
  return {
    isResetting,
    lastResetAt: lastResetTimestamp,
    seedFile: path.basename(resolveGoldenSeedPath()),
  };
}

export async function resetDemoDatabase() {
  if (isResetting) {
    const error = new Error('Quá trình khôi phục dữ liệu đang diễn ra. Vui lòng thử lại sau giây lát.');
    error.status = 429;
    throw error;
  }

  isResetting = true;
  const seedPath = resolveGoldenSeedPath();
  const sql = fs.readFileSync(seedPath, 'utf8');

  const connection = await mysql.createConnection({
    ...getDirectConnectionConfig(),
    charset: 'utf8mb4',
    multipleStatements: true,
  });

  try {
    console.log(`[Demo] Bắt đầu nạp lại dữ liệu mẫu từ ${path.basename(seedPath)}...`);
    await connection.query(sql);
    // A seed reload can drop the schema back to dump state (and leave
    // schema_migrations rows out of sync). Clear runner-managed tracking
    // rows, then re-apply migrations (idempotent) so the demo database
    // always ends reset in a fully migrated, bootable state.
    const [trackingTables] = await connection.query(
      "SELECT 1 AS found FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'schema_migrations' LIMIT 1",
    );
    if (trackingTables.length > 0) {
      await connection.query('DELETE FROM schema_migrations WHERE filename >= ?', [FIRST_MANAGED_MIGRATION]);
    }
    await runMigrations(connection, { migrationsDirectory });
    lastResetTimestamp = new Date().toISOString();
    console.log(`[Demo] Khôi phục dữ liệu mẫu hoàn tất lúc ${lastResetTimestamp}.`);
    return {
      success: true,
      restoredAt: lastResetTimestamp,
      seedFile: path.basename(seedPath),
    };
  } finally {
    await connection.end();
    isResetting = false;
  }
}
