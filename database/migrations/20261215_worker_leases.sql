-- Slice 8 (PAND-19): heartbeat table for the standalone order-lifecycle
-- worker (server/src/worker.js). Each tick upserts one row per worker
-- name; liveness alerts can SELECT last_seen_at/last_status from here
-- instead of depending only on log pipelines. The MySQL advisory lock
-- ('nomnom_order_worker:<database>') remains the actual tick lease —
-- this table is observability only, never the lock itself.
--
-- Runner-managed and idempotent; run via `npm run db:migrate`.
-- Rollback: 20261215_worker_leases_rollback.sql.

CREATE TABLE IF NOT EXISTS `worker_leases` (
  `worker_name` VARCHAR(64) NOT NULL,
  `instance_id` VARCHAR(64) DEFAULT NULL,
  `last_seen_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_tick_at` DATETIME DEFAULT NULL,
  `last_status` VARCHAR(32) DEFAULT NULL,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`worker_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
