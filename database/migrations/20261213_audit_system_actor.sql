-- Slice 6 review fix (PAND-17, Security Auditor Low): background QueryDR
-- reconciliation (Slice 8 worker, actorId = NULL) must still write an
-- audit_logs trail. audit_logs.admin_id was NOT NULL (FK to users), so
-- system-actor audit rows could not be recorded at all.
--
-- This migration makes admin_id nullable: NULL means the system actor
-- (background reconciliation), never an anonymous human admin — admin-API
-- paths always pass a real admin id. Re-applying the MODIFY is a no-op.
-- Runner-managed and idempotent; run via `npm run db:migrate`.
--
-- Rollback: 20261213_audit_system_actor_rollback.sql (delete NULL-admin
-- rows first, or the NOT NULL restore fails).

ALTER TABLE `audit_logs`
  MODIFY COLUMN `admin_id` bigint unsigned DEFAULT NULL;
