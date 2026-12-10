-- Rollback for 20261211_boot_ddl_catchup.sql (Slice 7, PAND-15).
--
-- Removes only the objects that exist in NO canonical dump
-- (database/nomnom.sql) and were added solely by the catch-up migration.
-- Tables created with CREATE TABLE IF NOT EXISTS are intentionally kept:
-- they may hold data and are also present in the canonical dump.
--
-- After running this file, delete the tracking row so the migration can be
-- applied again:
--   DELETE FROM schema_migrations WHERE filename = '20261211_boot_ddl_catchup.sql';
--
-- WARNING: the owning application code expects orders.delivering_at and the
-- restaurant address-change coordinate columns (see schemaCheck). Roll back
-- the application with the schema, then run db:migrate to restore.

ALTER TABLE `orders` DROP COLUMN `delivering_at`;
ALTER TABLE `restaurant_address_change_requests` DROP COLUMN `current_latitude`;
ALTER TABLE `restaurant_address_change_requests` DROP COLUMN `current_longitude`;
ALTER TABLE `restaurant_address_change_requests` DROP COLUMN `proposed_latitude`;
ALTER TABLE `restaurant_address_change_requests` DROP COLUMN `proposed_longitude`;
