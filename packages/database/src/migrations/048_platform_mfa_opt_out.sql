-- ============================================================================
-- Enterprise Attendance Platform - Migration 048
-- Platform administrators may turn off their own two-step sign-in.
--
--   users.mfa_opted_out_at   set when a platform administrator turns off their
--                            own two-step sign-in. That account is then exempt
--                            from the platform-administrator requirement (at
--                            sign-in and on every request) until it turns
--                            two-step on again or an administrator resets it.
--                            Other platform administrators and every workspace
--                            policy are unaffected.
--
-- Additive + backward compatible: nullable column, no backfill.
-- ============================================================================

ALTER TABLE users
  ADD COLUMN mfa_opted_out_at DATETIME(6) NULL;
