-- Rollback for 20261212_refund_reconciliation.sql (Slice 6, PAND-17).
--
-- Drops the reconciliation columns/index/FK added to payment_refunds.
-- No data migration is needed: the columns only hold reconciliation
-- bookkeeping. Roll back the application with the schema, then delete the
-- tracking row so the migration can be applied again:
--   DELETE FROM schema_migrations WHERE filename = '20261212_refund_reconciliation.sql';
-- then run `npm run db:migrate` to restore.

ALTER TABLE `payment_refunds` DROP FOREIGN KEY `fk_payment_refunds_reconciled_by`;
ALTER TABLE `payment_refunds` DROP KEY `idx_payment_refunds_reconcile`;
ALTER TABLE `payment_refunds` DROP COLUMN `reconcile_note`;
ALTER TABLE `payment_refunds` DROP COLUMN `reconciled_by_admin_id`;
ALTER TABLE `payment_refunds` DROP COLUMN `next_reconcile_at`;
ALTER TABLE `payment_refunds` DROP COLUMN `last_reconciled_at`;
ALTER TABLE `payment_refunds` DROP COLUMN `reconcile_attempts`;
