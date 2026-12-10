-- Slice 5 (PAND-14): payment/wallet concurrency hardening.
-- 1. Late VNPay payment on an expired/cancelled order raises an Admin alert.
--    The value list must stay identical to the boot-time ensure in
--    server/src/index.js (including 'order_delivering', which production
--    rows already use) or applying this migration on a booted database
--    fails when MySQL tries to remove an in-use enum value.
ALTER TABLE `notifications`
  MODIFY COLUMN `type` ENUM(
    'order_placed', 'order_accepted', 'order_ready', 'order_picked_up', 'order_delivering',
    'order_delivered', 'order_cancelled', 'payment_succeeded', 'payment_failed', 'payout_status',
    'kyc_status', 'system', 'late_payment_requires_refund'
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;

-- 2. Merchant wallet credit is exactly-once at the DB level: at most one
--    transaction per (wallet, reference, type). Rows with NULL reference
--    components never collide (MySQL treats NULLs as distinct).
--    Self-contained: first delete duplicate rows, keeping the earliest id
--    per group, so the ALTER below cannot fail on long-lived databases.
DELETE wt FROM `wallet_transactions` wt
JOIN `wallet_transactions` dup
  ON dup.wallet_id = wt.wallet_id
 AND dup.reference_type = wt.reference_type
 AND dup.reference_id = wt.reference_id
 AND dup.tx_type = wt.tx_type
 AND dup.id > wt.id
WHERE wt.reference_type IS NOT NULL AND wt.reference_id IS NOT NULL;

ALTER TABLE `wallet_transactions`
  ADD UNIQUE KEY `uq_wallet_tx_reference` (`wallet_id`, `reference_type`, `reference_id`, `tx_type`);
