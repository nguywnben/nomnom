-- Rollback for 20261213_audit_system_actor.sql (Slice 6 review fix, PAND-17).
--
-- WARNING: restoring NOT NULL fails while system-actor rows (admin_id IS
-- NULL) exist. Delete or reassign them first:
--   DELETE FROM audit_logs WHERE admin_id IS NULL;
-- Then restore the constraint and delete the tracking row so the migration
-- can be applied again:
--   DELETE FROM schema_migrations WHERE filename = '20261213_audit_system_actor.sql';
-- then run `npm run db:migrate` to restore.

ALTER TABLE `audit_logs`
  MODIFY COLUMN `admin_id` bigint unsigned NOT NULL;
