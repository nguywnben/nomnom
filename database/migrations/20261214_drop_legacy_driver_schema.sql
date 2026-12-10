-- Slice 9 (PAND-18): contract phase of the expand/contract removal of the
-- legacy driver schema (audit finding 11, ADR-001 three-role model).
-- The expand phase already happened: no runtime route, page, or query reads
-- `driver_*` tables/columns or the 'driver' role value. This migration is
-- the destructive contract step, in its own deploy after that decoupling:
--   * DROP TABLE driver_assignments, driver_profiles
--   * DROP orders.driver_id (+ FK fk_ord_driver, index idx_ord_driver)
--   * DROP orders.driver_earning
--   * Remove 'driver' from the five role ENUMs (users.primary_role,
--     user_roles.role, wallets.owner_type, order_status_logs.changed_by_role,
--     orders.cancelled_by_role)
--
-- REQUIRED before applying (docs/RELEASE_RUNBOOK.md section 3):
--   npm run backup:db
--   npm run verify:restore
--   npm run db:preflight-driver-drop   (must exit 0: zero driver rows)
--   npm run db:migrate
-- The nn_assert_no_driver_data guard below re-checks the zero-row
-- precondition inside the migration and aborts (SIGNAL) instead of
-- dropping data if any driver row still exists.
--
-- Idempotency contract (runner-managed): every drop is guarded and the
-- ENUM MODIFYs are no-ops on a database that already matches the
-- regenerated database/nomnom.sql (fresh import), so CI's second
-- `db:migrate` and fresh dump imports are safe. Run via
-- `npm run db:migrate` only (CREATE PROCEDURE guards; see
-- docs/RELEASE_RUNBOOK.md section 3).
--
-- Rollback: 20261214_drop_legacy_driver_schema_rollback.sql restores the
-- schema only; dropped rows come back only from the pre-migration backup.

DROP PROCEDURE IF EXISTS `nn_assert_no_driver_data`;
CREATE PROCEDURE `nn_assert_no_driver_data`()
BEGIN
  DECLARE n BIGINT DEFAULT 0;

  IF EXISTS (
    SELECT 1 FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'driver_profiles'
  ) THEN
    SELECT COUNT(*) INTO n FROM `driver_profiles`;
    IF n > 0 THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'driver_profiles still has rows; aborting driver schema drop (see db:preflight-driver-drop)';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'driver_assignments'
  ) THEN
    SELECT COUNT(*) INTO n FROM `driver_assignments`;
    IF n > 0 THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'driver_assignments still has rows; aborting driver schema drop (see db:preflight-driver-drop)';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'driver_id'
  ) THEN
    SELECT COUNT(*) INTO n FROM `orders` WHERE `driver_id` IS NOT NULL;
    IF n > 0 THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'orders.driver_id still referenced; aborting driver schema drop (see db:preflight-driver-drop)';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'driver_earning'
  ) THEN
    SELECT COUNT(*) INTO n FROM `orders` WHERE `driver_earning` <> 0;
    IF n > 0 THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'orders.driver_earning still non-zero; aborting driver schema drop (see db:preflight-driver-drop)';
    END IF;
  END IF;

  SELECT COUNT(*) INTO n FROM `users` WHERE `primary_role` = 'driver';
  IF n > 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'users.primary_role still contains driver; aborting driver schema drop (see db:preflight-driver-drop)';
  END IF;

  SELECT COUNT(*) INTO n FROM `user_roles` WHERE `role` = 'driver';
  IF n > 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'user_roles.role still contains driver; aborting driver schema drop (see db:preflight-driver-drop)';
  END IF;

  SELECT COUNT(*) INTO n FROM `wallets` WHERE `owner_type` = 'driver';
  IF n > 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'wallets.owner_type still contains driver; aborting driver schema drop (see db:preflight-driver-drop)';
  END IF;

  SELECT COUNT(*) INTO n FROM `order_status_logs` WHERE `changed_by_role` = 'driver';
  IF n > 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'order_status_logs.changed_by_role still contains driver; aborting driver schema drop (see db:preflight-driver-drop)';
  END IF;

  SELECT COUNT(*) INTO n FROM `orders` WHERE `cancelled_by_role` = 'driver';
  IF n > 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'orders.cancelled_by_role still contains driver; aborting driver schema drop (see db:preflight-driver-drop)';
  END IF;
END;

DROP PROCEDURE IF EXISTS `nn_drop_fk`;
CREATE PROCEDURE `nn_drop_fk`(IN p_table VARCHAR(64), IN p_constraint VARCHAR(64))
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND CONSTRAINT_NAME = p_constraint
  ) THEN
    SET @nn_sql = CONCAT('ALTER TABLE `', p_table, '` DROP FOREIGN KEY `', p_constraint, '`');
    PREPARE nn_stmt FROM @nn_sql;
    EXECUTE nn_stmt;
    DEALLOCATE PREPARE nn_stmt;
  END IF;
END;

DROP PROCEDURE IF EXISTS `nn_drop_index`;
CREATE PROCEDURE `nn_drop_index`(IN p_table VARCHAR(64), IN p_index VARCHAR(64))
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND INDEX_NAME = p_index
  ) THEN
    SET @nn_sql = CONCAT('ALTER TABLE `', p_table, '` DROP INDEX `', p_index, '`');
    PREPARE nn_stmt FROM @nn_sql;
    EXECUTE nn_stmt;
    DEALLOCATE PREPARE nn_stmt;
  END IF;
END;

DROP PROCEDURE IF EXISTS `nn_drop_column`;
CREATE PROCEDURE `nn_drop_column`(IN p_table VARCHAR(64), IN p_column VARCHAR(64))
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND COLUMN_NAME = p_column
  ) THEN
    SET @nn_sql = CONCAT('ALTER TABLE `', p_table, '` DROP COLUMN `', p_column, '`');
    PREPARE nn_stmt FROM @nn_sql;
    EXECUTE nn_stmt;
    DEALLOCATE PREPARE nn_stmt;
  END IF;
END;

-- Zero-row precondition (aborts the migration if driver data remains).
CALL `nn_assert_no_driver_data`();

-- Contract drops: FK and index first, then the columns, then the tables.
CALL `nn_drop_fk`('orders', 'fk_ord_driver');
CALL `nn_drop_index`('orders', 'idx_ord_driver');
CALL `nn_drop_column`('orders', 'driver_id');
CALL `nn_drop_column`('orders', 'driver_earning');

DROP TABLE IF EXISTS `driver_assignments`;
DROP TABLE IF EXISTS `driver_profiles`;

-- Remove 'driver' from the five role ENUMs (no-op when already removed).
ALTER TABLE `users`
  MODIFY COLUMN `primary_role` enum('customer','merchant','admin')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'customer';

ALTER TABLE `user_roles`
  MODIFY COLUMN `role` enum('customer','merchant','admin')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;

ALTER TABLE `wallets`
  MODIFY COLUMN `owner_type` enum('merchant')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;

ALTER TABLE `order_status_logs`
  MODIFY COLUMN `changed_by_role` enum('customer','merchant','admin','system')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;

ALTER TABLE `orders`
  MODIFY COLUMN `cancelled_by_role` enum('customer','merchant','admin','system')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL;

DROP PROCEDURE IF EXISTS `nn_assert_no_driver_data`;
DROP PROCEDURE IF EXISTS `nn_drop_fk`;
DROP PROCEDURE IF EXISTS `nn_drop_index`;
DROP PROCEDURE IF EXISTS `nn_drop_column`;
