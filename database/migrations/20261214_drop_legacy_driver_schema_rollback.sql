-- Rollback for 20261214_drop_legacy_driver_schema.sql (Slice 9, PAND-18).
--
-- WARNING: this restores the SCHEMA only. Rows dropped by the contract
-- migration (driver_profiles, driver_assignments, orders.driver_id /
-- driver_earning values) are NOT recreated here; restore them from the
-- backup taken before migrating (`npm run backup:db`, rehearsed with
-- `npm run verify:restore`).
--
-- After running this file by hand, make the runner forget the forward
-- migration so it can be applied again:
--   DELETE FROM schema_migrations WHERE filename = '20261214_drop_legacy_driver_schema.sql';
-- then run `npm run db:migrate` to re-apply the contract drop.
-- Run via the MySQL client / Node with multipleStatements, never through
-- `npm run db:migrate` (rollback files are manual scripts).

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

-- Restore the two legacy tables with their pre-migration definitions
-- (empty: dropped rows are recovered from backup, not by this script).
CREATE TABLE IF NOT EXISTS `driver_profiles` (
  `user_id` bigint unsigned NOT NULL,
  `national_id` varchar(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `driver_license_no` varchar(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `vehicle_type` enum('motorbike','bicycle','car') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'motorbike',
  `vehicle_model` varchar(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `license_plate` varchar(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `id_card_url` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `driver_license_url` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `portrait_url` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `bank_account_no` varchar(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `bank_name` varchar(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `bank_account_holder` varchar(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `rating_avg` decimal(3,2) NOT NULL DEFAULT '0.00',
  `total_trips` int unsigned NOT NULL DEFAULT '0',
  `approval_status` enum('pending','approved','rejected','suspended') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending',
  `approved_at` datetime DEFAULT NULL,
  `approved_by_admin_id` bigint unsigned DEFAULT NULL,
  `is_online` tinyint(1) NOT NULL DEFAULT '0',
  `current_lat` decimal(10,7) DEFAULT NULL,
  `current_lng` decimal(10,7) DEFAULT NULL,
  `last_location_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`),
  UNIQUE KEY `national_id` (`national_id`),
  KEY `idx_drv_online` (`is_online`),
  KEY `idx_drv_status` (`approval_status`),
  KEY `fk_drv_approver` (`approved_by_admin_id`),
  CONSTRAINT `fk_drv_approver` FOREIGN KEY (`approved_by_admin_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_drv_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `driver_assignments` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` bigint unsigned NOT NULL,
  `driver_id` bigint unsigned NOT NULL,
  `assigned_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `arrived_pickup_at` datetime DEFAULT NULL,
  `picked_up_at` datetime DEFAULT NULL,
  `arrived_dropoff_at` datetime DEFAULT NULL,
  `delivered_at` datetime DEFAULT NULL,
  `status` enum('assigned','en_route_pickup','at_pickup','picked_up','en_route_dropoff','at_dropoff','delivered','cancelled') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'assigned',
  `distance_km` decimal(6,2) NOT NULL DEFAULT '0.00',
  `earning_amount` bigint unsigned NOT NULL DEFAULT '0',
  `proof_photo_url` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `order_id` (`order_id`),
  KEY `idx_da_driver` (`driver_id`,`status`),
  CONSTRAINT `fk_da_driver` FOREIGN KEY (`driver_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_da_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Restore the orders columns at their pre-migration positions, then the
-- index and FK that pointed at driver_id.
CALL `nn_add_column`('orders', 'driver_id', 'bigint unsigned DEFAULT NULL AFTER `voucher_id`');
CALL `nn_add_column`('orders', 'driver_earning', "bigint unsigned NOT NULL DEFAULT '0' AFTER `total_amount`");
CALL `nn_add_index`('orders', 'idx_ord_driver', 'KEY `idx_ord_driver` (`driver_id`,`status`)');
CALL `nn_add_fk`('orders', 'fk_ord_driver', 'FOREIGN KEY (`driver_id`) REFERENCES `users` (`id`) ON DELETE SET NULL');

-- Restore 'driver' in the five role ENUMs (idempotent MODIFYs).
ALTER TABLE `users`
  MODIFY COLUMN `primary_role` enum('customer','merchant','driver','admin')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'customer';

ALTER TABLE `user_roles`
  MODIFY COLUMN `role` enum('customer','merchant','driver','admin')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;

ALTER TABLE `wallets`
  MODIFY COLUMN `owner_type` enum('driver','merchant')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;

ALTER TABLE `order_status_logs`
  MODIFY COLUMN `changed_by_role` enum('customer','merchant','driver','admin','system')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;

ALTER TABLE `orders`
  MODIFY COLUMN `cancelled_by_role` enum('customer','merchant','driver','admin','system')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL;

DROP PROCEDURE IF EXISTS `nn_add_column`;
DROP PROCEDURE IF EXISTS `nn_add_index`;
DROP PROCEDURE IF EXISTS `nn_add_fk`;
