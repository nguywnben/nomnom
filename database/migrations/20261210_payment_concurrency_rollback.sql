-- Rollback for 20261210_payment_concurrency.sql
ALTER TABLE `wallet_transactions` DROP INDEX `uq_wallet_tx_reference`;

DELETE FROM `notifications` WHERE `type` = 'late_payment_requires_refund';

ALTER TABLE `notifications`
  MODIFY COLUMN `type` ENUM(
    'order_placed', 'order_accepted', 'order_ready', 'order_picked_up', 'order_delivering',
    'order_delivered', 'order_cancelled', 'payment_succeeded', 'payment_failed', 'payout_status',
    'kyc_status', 'system'
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;
