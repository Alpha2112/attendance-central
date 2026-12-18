-- ============================================================================
-- Enterprise Attendance Platform - Migration 049
-- Two-step sign-in for platform administrators is OFF by default.
--
-- Migration 041 seeded `mfa_platform_admins_required` = true. The default is now
-- false in every environment: a platform administrator turns it on in
-- Platform → Settings (or the server locks it on with PLATFORM_MFA_REQUIRED=true).
--
-- Only the untouched seed row is changed (updated_by IS NULL): a value an
-- administrator already chose is kept. A missing row is created as false.
-- Data-only and idempotent: nothing is dropped.
-- ============================================================================

UPDATE platform_settings
   SET value = CAST('false' AS JSON),
       description = 'Platform administrators must use two-step sign-in (off by default, PLATFORM_MFA_REQUIRED=true locks it on).'
 WHERE setting_key = 'mfa_platform_admins_required'
   AND updated_by IS NULL;

INSERT IGNORE INTO platform_settings (setting_key, value, description)
  VALUES ('mfa_platform_admins_required', CAST('false' AS JSON),
          'Platform administrators must use two-step sign-in (off by default, PLATFORM_MFA_REQUIRED=true locks it on).');
