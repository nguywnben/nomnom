-- Rollback for 20261210_refresh_token_remembered.sql
ALTER TABLE `refresh_tokens` DROP COLUMN `is_remembered`;
