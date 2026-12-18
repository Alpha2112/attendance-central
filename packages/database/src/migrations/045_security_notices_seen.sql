-- ============================================================================
-- Enterprise Attendance Platform - Migration 045
-- Notification bell: security notices (new-device sign-ins).
--
--   users.security_notices_seen_at   when the user last opened the bell; notices
--                                    newer than this are unread. NULL = never
--                                    opened (everything on record is unread).
--
-- Additive + backward compatible: nullable column, no backfill.
-- ============================================================================

ALTER TABLE users
  ADD COLUMN security_notices_seen_at DATETIME(6) NULL;
