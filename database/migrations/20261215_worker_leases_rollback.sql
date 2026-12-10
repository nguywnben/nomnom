-- Rollback for 20261215_worker_leases.sql (Slice 8, PAND-19).
--
-- Stop the standalone worker first (its heartbeat upsert is best-effort
-- and tolerates a missing table, so old worker builds keep ticking).
-- Then delete the tracking row so the migration can be applied again:
--   DELETE FROM schema_migrations WHERE filename = '20261215_worker_leases.sql';
-- then run `npm run db:migrate` to restore.

DROP TABLE IF EXISTS `worker_leases`;
