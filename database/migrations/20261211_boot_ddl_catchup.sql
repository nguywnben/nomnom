-- Slice 7 (PAND-15): fold every boot-time runtime DDL helper that used to run
-- in server/src/index.js (ensure* functions) and server/src/lib/wave5Schema.js
-- into one idempotent catch-up migration. The web server no longer issues DDL
-- at startup; schema changes ship only through `npm run db:migrate`.
--
-- Idempotency contract (required for runner-managed migrations): every
-- statement below is safe to execute on a database that already matches
-- database/nomnom.sql (guarded ADD COLUMN / INDEX / FK, CREATE TABLE
-- IF NOT EXISTS, INSERT IGNORE) and on an older database that is missing
-- some of these objects. MySQL DDL implicitly commits, so a migration that
-- fails halfway can be re-run after fixing the cause.
--
-- Execution note: run via `npm run db:migrate` only. The CREATE PROCEDURE
-- guards below need the CREATE ROUTINE privilege and do not work when this
-- file is piped to the mysql CLI (no DELIMITER); they are also unsupported
-- on TiDB. See docs/RELEASE_RUNBOOK.md section 3.
--
-- Rollback: see 20261211_boot_ddl_catchup_rollback.sql.

-- ---------------------------------------------------------------------------
-- Guard helpers (dropped at the end of this file)
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- Tables previously created at boot (CREATE TABLE IF NOT EXISTS)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `home_page_settings` (
  `id` tinyint UNSIGNED NOT NULL PRIMARY KEY,
  `config_json` json NOT NULL,
  `updated_by_admin_id` bigint UNSIGNED DEFAULT NULL,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `vouchers` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint UNSIGNED DEFAULT NULL,
  `created_by_user_id` bigint UNSIGNED NOT NULL,
  `code` varchar(40) COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` varchar(160) COLLATE utf8mb4_unicode_ci NOT NULL,
  `description` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `discount_type` enum('percent','fixed') COLLATE utf8mb4_unicode_ci NOT NULL,
  `discount_value` bigint UNSIGNED NOT NULL,
  `max_discount_amount` bigint UNSIGNED DEFAULT NULL,
  `min_order_amount` bigint UNSIGNED NOT NULL DEFAULT '0',
  `usage_limit` int UNSIGNED DEFAULT NULL,
  `per_user_limit` int UNSIGNED NOT NULL DEFAULT '1',
  `starts_at` datetime NOT NULL,
  `ends_at` datetime NOT NULL,
  `status` enum('draft','active','paused') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'draft',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_vouchers_code` (`code`),
  KEY `idx_vouchers_restaurant_status_window` (`restaurant_id`, `status`, `starts_at`, `ends_at`),
  KEY `idx_vouchers_created_by` (`created_by_user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `customer_saved_vouchers` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `customer_id` bigint UNSIGNED NOT NULL,
  `voucher_id` bigint UNSIGNED NOT NULL,
  `saved_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_customer_voucher` (`customer_id`, `voucher_id`),
  KEY `idx_customer` (`customer_id`),
  KEY `idx_voucher` (`voucher_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `customer_dismissed_vouchers` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `customer_id` bigint UNSIGNED NOT NULL,
  `voucher_id` bigint UNSIGNED NOT NULL,
  `dismissed_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_customer_dismissed` (`customer_id`, `voucher_id`),
  KEY `idx_customer` (`customer_id`),
  KEY `idx_voucher` (`voucher_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `voucher_redemptions` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `voucher_id` bigint UNSIGNED NOT NULL,
  `customer_id` bigint UNSIGNED NOT NULL,
  `order_id` bigint UNSIGNED NOT NULL,
  `discount_amount` bigint UNSIGNED NOT NULL,
  `status` enum('reserved','redeemed','released') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'reserved',
  `redeemed_at` datetime DEFAULT NULL,
  `released_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_voucher_redemptions_order` (`order_id`),
  KEY `idx_voucher_redemptions_usage` (`voucher_id`, `status`),
  KEY `idx_voucher_redemptions_customer` (`voucher_id`, `customer_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `payment_refunds` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `payment_id` bigint UNSIGNED NOT NULL,
  `order_id` bigint UNSIGNED NOT NULL,
  `request_id` varchar(120) COLLATE utf8mb4_unicode_ci NOT NULL,
  `amount` bigint UNSIGNED NOT NULL,
  `status` enum('initiated','succeeded','failed') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'initiated',
  `gateway_txn_id` varchar(120) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `failure_reason` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `raw_response` json DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `completed_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payment_refunds_request` (`request_id`),
  KEY `idx_payment_refunds_payment` (`payment_id`, `status`),
  KEY `idx_payment_refunds_order` (`order_id`, `status`),
  CONSTRAINT `fk_payment_refunds_payment` FOREIGN KEY (`payment_id`) REFERENCES `payments` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_payment_refunds_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `order_checkout_idempotency` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  `idempotency_key` VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `request_hash` CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `order_id` BIGINT UNSIGNED DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_checkout_customer_key` (`customer_id`, `idempotency_key`),
  KEY `idx_checkout_order` (`order_id`),
  CONSTRAINT `fk_checkout_customer` FOREIGN KEY (`customer_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_checkout_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `uploaded_assets` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_user_id` BIGINT UNSIGNED NOT NULL,
  `public_id` VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `secure_url` VARCHAR(1000) NOT NULL,
  `folder` VARCHAR(40) NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `deleted_at` DATETIME DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_uploaded_assets_public_id` (`public_id`),
  KEY `idx_uploaded_assets_owner` (`owner_user_id`, `deleted_at`),
  CONSTRAINT `fk_uploaded_assets_owner` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `conversations` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `order_id` bigint UNSIGNED NOT NULL,
  `restaurant_id` bigint UNSIGNED NOT NULL,
  `participant_one_user_id` bigint UNSIGNED NOT NULL,
  `participant_one_role` enum('customer','merchant','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `participant_two_user_id` bigint UNSIGNED NOT NULL,
  `participant_two_role` enum('customer','merchant','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `subject` varchar(200) COLLATE utf8mb4_unicode_ci NOT NULL,
  `last_message_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_conversation_order_pair` (`order_id`, `participant_one_user_id`, `participant_two_user_id`),
  KEY `idx_conversation_participant_one` (`participant_one_user_id`, `last_message_at`),
  KEY `idx_conversation_participant_two` (`participant_two_user_id`, `last_message_at`),
  CONSTRAINT `fk_conversation_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_conversation_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_conversation_participant_one` FOREIGN KEY (`participant_one_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_conversation_participant_two` FOREIGN KEY (`participant_two_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `chat_messages` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `conversation_id` bigint UNSIGNED NOT NULL,
  `sender_user_id` bigint UNSIGNED NOT NULL,
  `body` varchar(2000) COLLATE utf8mb4_unicode_ci NOT NULL,
  `read_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_chat_messages_conversation` (`conversation_id`, `id`),
  KEY `idx_chat_messages_unread` (`conversation_id`, `read_at`, `sender_user_id`),
  CONSTRAINT `fk_chat_message_conversation` FOREIGN KEY (`conversation_id`) REFERENCES `conversations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_chat_message_sender` FOREIGN KEY (`sender_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `audit_logs` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `admin_id` bigint UNSIGNED NOT NULL,
  `action` varchar(100) NOT NULL,
  `target_type` varchar(50) NOT NULL,
  `target_id` varchar(100) DEFAULT NULL,
  `metadata` json DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_audit_logs_admin` FOREIGN KEY (`admin_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `registration_pending` (
  `email` VARCHAR(160) NOT NULL,
  `full_name` VARCHAR(120) NOT NULL,
  `password_hash` VARCHAR(255) NOT NULL,
  `avatar_url` VARCHAR(500) NOT NULL,
  `expires_at` DATETIME NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- Columns previously added at boot (guarded ADD COLUMN)
-- ---------------------------------------------------------------------------
CALL `nn_add_column`('users', 'suspension_expires_at', 'datetime DEFAULT NULL');
CALL `nn_add_column`('users', 'suspension_reason', 'text DEFAULT NULL');
CALL `nn_add_column`('vouchers', 'restaurant_id', 'bigint UNSIGNED DEFAULT NULL AFTER id');
CALL `nn_add_column`('vouchers', 'is_public', "tinyint(1) NOT NULL DEFAULT 1 AFTER status");
CALL `nn_add_column`('orders', 'voucher_id', 'bigint UNSIGNED DEFAULT NULL AFTER restaurant_id');
CALL `nn_add_column`('orders', 'voucher_code_snapshot', 'varchar(40) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER discount_amount');
CALL `nn_add_column`('orders', 'delivering_at', 'DATETIME NULL AFTER picked_up_at');
CALL `nn_add_column`('payments', 'gateway_reference', 'varchar(120) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER gateway');
CALL `nn_add_column`('payments', 'gateway_created_at', 'datetime DEFAULT NULL AFTER gateway_txn_id');
CALL `nn_add_column`('restaurants', 'approved_at', 'datetime DEFAULT NULL AFTER status');
CALL `nn_add_column`('restaurants', 'approved_by_admin_id', 'bigint UNSIGNED DEFAULT NULL AFTER approved_at');
CALL `nn_add_column`('restaurants', 'rejection_reason', 'varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER approved_by_admin_id');
CALL `nn_add_column`('restaurants', 'bank_account_no', 'varchar(40) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER rejection_reason');
CALL `nn_add_column`('restaurants', 'bank_name', 'varchar(120) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER bank_account_no');
CALL `nn_add_column`('restaurants', 'bank_account_holder', 'varchar(120) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER bank_name');
CALL `nn_add_column`('reviews', 'menu_item_id', 'bigint UNSIGNED NULL');
CALL `nn_add_column`('reviews', 'is_edited', 'tinyint(1) NOT NULL DEFAULT 0');
CALL `nn_add_column`('refresh_tokens', 'is_remembered', 'tinyint(1) DEFAULT NULL AFTER expires_at');
CALL `nn_add_column`('restaurant_address_change_requests', 'current_latitude', 'DECIMAL(10,7) NULL');
CALL `nn_add_column`('restaurant_address_change_requests', 'current_longitude', 'DECIMAL(10,7) NULL');
CALL `nn_add_column`('restaurant_address_change_requests', 'proposed_latitude', 'DECIMAL(10,7) NULL');
CALL `nn_add_column`('restaurant_address_change_requests', 'proposed_longitude', 'DECIMAL(10,7) NULL');

-- ---------------------------------------------------------------------------
-- Indexes / constraints previously added at boot (guarded)
-- ---------------------------------------------------------------------------
CALL `nn_add_index`('payments', 'uq_payments_gateway_reference', 'UNIQUE KEY `uq_payments_gateway_reference` (`gateway_reference`)');
CALL `nn_add_index`('reviews', 'unique_order_item', 'UNIQUE KEY `unique_order_item` (`customer_id`, `order_id`, `menu_item_id`)');
CALL `nn_add_fk`('reviews', 'fk_reviews_menu_item', 'FOREIGN KEY (`menu_item_id`) REFERENCES `menu_items` (`id`) ON DELETE SET NULL');

-- Merchant wallet credit exactly-once (Slice 5): dedupe first (no-op when the
-- unique key already exists or no duplicates remain), then add guarded.
DELETE wt FROM `wallet_transactions` wt
JOIN `wallet_transactions` dup
  ON dup.wallet_id = wt.wallet_id
 AND dup.reference_type = wt.reference_type
 AND dup.reference_id = wt.reference_id
 AND dup.tx_type = wt.tx_type
 AND dup.id > wt.id
WHERE wt.reference_type IS NOT NULL AND wt.reference_id IS NOT NULL;
CALL `nn_add_index`('wallet_transactions', 'uq_wallet_tx_reference', 'UNIQUE KEY `uq_wallet_tx_reference` (`wallet_id`, `reference_type`, `reference_id`, `tx_type`)');

-- ---------------------------------------------------------------------------
-- Enum widenings previously applied at boot (re-applying is a no-op)
-- ---------------------------------------------------------------------------
ALTER TABLE `orders` MODIFY COLUMN `status` enum(
  'pending_payment', 'payment_failed', 'placed', 'accepted', 'preparing',
  'ready_for_pickup', 'picked_up', 'delivering', 'delivered', 'cancelled',
  'failed', 'expired'
) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending_payment';

ALTER TABLE `notifications` MODIFY COLUMN `type` ENUM(
  'order_placed', 'order_accepted', 'order_ready', 'order_picked_up', 'order_delivering',
  'order_delivered', 'order_cancelled', 'payment_succeeded', 'payment_failed',
  'payout_status', 'kyc_status', 'system', 'late_payment_requires_refund'
) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;

-- ---------------------------------------------------------------------------
-- Seed rows previously inserted at boot (INSERT IGNORE keeps this a no-op
-- on databases that already have them, e.g. a fresh database/nomnom.sql import)
-- ---------------------------------------------------------------------------
INSERT IGNORE INTO `home_page_settings` (`id`, `config_json`) VALUES (1, '{"hero":{"title":"Đói bụng? Đặt món ngay.","subtitle":"Khám phá món ngon giao siêu tốc từ các quán ăn hàng đầu quanh bạn.","imageUrl":"https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=1800&q=80"},"sections":[{"id":"cuisines","label":"Loại hình ẩm thực","isVisible":true,"sortOrder":1},{"id":"featured-dishes","label":"Món nổi bật từ nhiều quán","isVisible":true,"sortOrder":2},{"id":"nearby-dishes","label":"Các món gần bạn","isVisible":true,"sortOrder":3},{"id":"promos","label":"Banner chiến dịch","isVisible":true,"sortOrder":4},{"id":"trending","label":"Thịnh hành","isVisible":true,"sortOrder":5},{"id":"order-again","label":"Đặt lại món","isVisible":true,"sortOrder":6},{"id":"featured-restaurants","label":"Quán ăn nổi bật","isVisible":true,"sortOrder":7},{"id":"moods","label":"Theo tâm trạng","isVisible":true,"sortOrder":8},{"id":"partner","label":"Hợp tác với NomNom","isVisible":true,"sortOrder":9}],"moods":[{"id":"comfort","label":"Món ăn quen thuộc","subtitle":"Burger, mì Ý, mì ramen","imageUrl":"https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=800&q=80","linkUrl":"/app/search?cuisine=american","isVisible":true,"sortOrder":1},{"id":"healthy","label":"Món ăn tốt cho sức khỏe","subtitle":"Rau xanh, ngũ cốc, protein","imageUrl":"https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=800&q=80","linkUrl":"/app/search?cuisine=healthy","isVisible":true,"sortOrder":2},{"id":"sweet","label":"Món ngọt","subtitle":"Bánh ngọt, bánh donut, kem","imageUrl":"https://images.unsplash.com/photo-1551024601-bec78aea704b?auto=format&fit=crop&w=800&q=80","linkUrl":"/app/search?cuisine=bakery","isVisible":true,"sortOrder":3},{"id":"fast","label":"Ăn nhẹ","subtitle":"Sẵn sàng dưới 25 phút","imageUrl":"https://images.unsplash.com/photo-1565299585323-38d6b0865b47?auto=format&fit=crop&w=800&q=80","linkUrl":"/app/search?cuisine=mexican","isVisible":true,"sortOrder":4}]}');

-- Seeded only on a database with no vouchers yet and an existing user 1
-- (matches the old boot branch; avoids re-seeding admin-deleted codes and
-- FK failures on non-demo databases).
INSERT IGNORE INTO `vouchers` (`code`, `name`, `description`, `discount_type`, `discount_value`, `min_order_amount`, `max_discount_amount`, `starts_at`, `ends_at`, `status`, `created_by_user_id`)
SELECT seed.code, seed.name, seed.description, seed.discount_type, seed.discount_value, seed.min_order_amount, seed.max_discount_amount, seed.starts_at, seed.ends_at, seed.status, seed.created_by_user_id
FROM (
  SELECT 'NOMNOM15' AS code, 'NOMNOM15' AS name, 'Giảm 15%' AS description, 'percent' AS discount_type, 15 AS discount_value, 0 AS min_order_amount, 250000 AS max_discount_amount, '2026-01-01 00:00:00' AS starts_at, '2027-12-31 23:59:59' AS ends_at, 'active' AS status, 1 AS created_by_user_id
  UNION ALL
  SELECT 'NEW50K', 'NEW50K', 'Giảm 50K', 'fixed', 50000, 200000, NULL, '2026-01-01 00:00:00', '2027-12-31 23:59:59', 'active', 1
) seed
WHERE EXISTS (SELECT 1 FROM `users` WHERE `id` = 1) AND NOT EXISTS (SELECT 1 FROM `vouchers`);

-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `nn_add_column`;
DROP PROCEDURE IF EXISTS `nn_add_index`;
DROP PROCEDURE IF EXISTS `nn_add_fk`;
