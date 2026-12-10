-- Slice 6 (PAND-17): reconciliation state for VNPay refunds stuck in
-- `initiated`. The QueryDR reconciliation service records how many times it
-- asked the gateway about a refund, when it last asked, when it may ask
-- again (exponential backoff), and which admin manually resolved it.
--
-- Runner-managed (filename >= 20261211_boot_ddl_catchup.sql), so every
-- statement is guarded and safe to re-run: on a fresh database/nomnom.sql
-- import the columns already exist and each CALL is a no-op; on an older
-- database the missing pieces are added. Run via `npm run db:migrate` only
-- (the CREATE PROCEDURE guards need the CREATE ROUTINE privilege).
--
-- Rollback: see 20261212_refund_reconciliation_rollback.sql.

DROP PROCEDURE IF EXISTS `nn_add_column`;
CREATE PROCEDURE `nn_add_column`(IN p_table VARCHAR(64), IN p_column VARCHAR(64), IN p_definition TEXT)
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND COLUMN_NAME = p_column
  ) THEN
    SET @nn_sql = CONCAT('ALTER TABLE `', p_table, '` ADD COLUMN `', p_column, '` ', p_definition);
    PREPARE nn_stmt FROM @nn_sql;
    EXECUTE nn_stmt;
    DEALLOCATE PREPARE nn_stmt;
  END IF;
END;

DROP PROCEDURE IF EXISTS `nn_add_index`;
CREATE PROCEDURE `nn_add_index`(IN p_table VARCHAR(64), IN p_index VARCHAR(64), IN p_definition TEXT)
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND INDEX_NAME = p_index
  ) THEN
    SET @nn_sql = CONCAT('ALTER TABLE `', p_table, '` ADD ', p_definition);
    PREPARE nn_stmt FROM @nn_sql;
    EXECUTE nn_stmt;
    DEALLOCATE PREPARE nn_stmt;
  END IF;
END;

DROP PROCEDURE IF EXISTS `nn_add_fk`;
CREATE PROCEDURE `nn_add_fk`(IN p_table VARCHAR(64), IN p_constraint VARCHAR(64), IN p_definition TEXT)
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND CONSTRAINT_NAME = p_constraint
  ) THEN
    SET @nn_sql = CONCAT('ALTER TABLE `', p_table, '` ADD CONSTRAINT `', p_constraint, '` ', p_definition);
    PREPARE nn_stmt FROM @nn_sql;
    EXECUTE nn_stmt;
    DEALLOCATE PREPARE nn_stmt;
  END IF;
END;

CALL `nn_add_column`('payment_refunds', 'reconcile_attempts', 'int UNSIGNED NOT NULL DEFAULT 0 AFTER `raw_response`');
CALL `nn_add_column`('payment_refunds', 'last_reconciled_at', 'datetime DEFAULT NULL AFTER `reconcile_attempts`');
CALL `nn_add_column`('payment_refunds', 'next_reconcile_at', 'datetime DEFAULT NULL AFTER `last_reconciled_at`');
CALL `nn_add_column`('payment_refunds', 'reconciled_by_admin_id', 'bigint UNSIGNED DEFAULT NULL AFTER `next_reconcile_at`');
CALL `nn_add_column`('payment_refunds', 'reconcile_note', 'varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `reconciled_by_admin_id`');

CALL `nn_add_index`('payment_refunds', 'idx_payment_refunds_reconcile', 'KEY `idx_payment_refunds_reconcile` (`status`, `next_reconcile_at`)');
CALL `nn_add_fk`('payment_refunds', 'fk_payment_refunds_reconciled_by', 'FOREIGN KEY (`reconciled_by_admin_id`) REFERENCES `users` (`id`) ON DELETE SET NULL');

DROP PROCEDURE IF EXISTS `nn_add_column`;
DROP PROCEDURE IF EXISTS `nn_add_index`;
DROP PROCEDURE IF EXISTS `nn_add_fk`;
