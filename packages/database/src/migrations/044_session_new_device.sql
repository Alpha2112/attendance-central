-- ============================================================================
-- Enterprise Attendance Platform - Migration 044
-- New-sign-in notice.
--
--   auth_sessions.new_device   1 when the sign-in came from a device (browser +
--                              system, versions ignored) this account had not
--                              used before. The owner is emailed, and "Your
--                              sessions" marks it.
--
-- Additive + backward compatible: defaulted column, no backfill.
-- ============================================================================

ALTER TABLE auth_sessions
  ADD COLUMN new_device TINYINT(1) NOT NULL DEFAULT 0;
