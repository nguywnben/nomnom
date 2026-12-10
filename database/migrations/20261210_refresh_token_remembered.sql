-- Slice 3 (PAND-13): preserve the remember-me choice across refresh rotation.
-- NULL means a legacy token issued before this column existed (treated as remembered).
ALTER TABLE `refresh_tokens`
  ADD COLUMN `is_remembered` tinyint(1) DEFAULT NULL AFTER `expires_at`;
