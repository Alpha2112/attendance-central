-- ============================================================================
-- Enterprise Attendance Platform - Migration 041
-- Two-step sign-in management.
--
--   tenants.mfa_policy            OFF | ADMINS | ALL — who in the workspace must use
--                                 two-step sign-in (applies at their next sign-in).
--   users.mfa_pending_secret_enc  a replacement authenticator being set up; the
--                                 active one keeps working until it is confirmed.
--   users.mfa_failed_attempts     consecutive wrong codes across all sign-ins;
--   users.mfa_locked_until        …10 lock two-step checks for 15 minutes.
--   users.sessions_valid_after    sessions issued before this are refused (set on
--                                 two-step reset / turn-off = sign out everywhere).
--   platform_settings             mfa_platform_admins_required (default on).
--   permissions                   security.view / security.manage.
--
-- Additive + backward compatible: defaulted / nullable columns, idempotent seeds.
-- ============================================================================

ALTER TABLE tenants
  ADD COLUMN mfa_policy VARCHAR(10) NOT NULL DEFAULT 'OFF';

ALTER TABLE users
  ADD COLUMN mfa_pending_secret_enc VARCHAR(255) NULL,
  ADD COLUMN mfa_failed_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN mfa_locked_until DATETIME(6) NULL,
  ADD COLUMN sessions_valid_after DATETIME(6) NULL;

INSERT IGNORE INTO platform_settings (setting_key, value, description)
  VALUES ('mfa_platform_admins_required', 'true',
          'Platform administrators must use two-step sign-in (always on in production).');

INSERT INTO permissions (code, name, description, module, page, action) VALUES
  ('security.view', 'View Security',
   'Open the workspace Security page: the two-step sign-in policy and who has it set up.',
   'Access Control', 'Security', 'view'),
  ('security.manage', 'Manage Security',
   'Change the workspace two-step sign-in policy and reset a member''s two-step sign-in.',
   'Access Control', 'Security', 'manage')
ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description),
  module = VALUES(module), page = VALUES(page), action = VALUES(action);

-- Whoever can see the Users page can see the Security page.
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT rp.role_id, sv.id
  FROM role_permissions rp
  JOIN permissions uv ON uv.id = rp.permission_id AND uv.code = 'users.view'
  JOIN permissions sv ON sv.code = 'security.view';

-- Changing it is for the administrative system roles; custom roles opt in on /roles.
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, sm.id
  FROM roles r
  JOIN permissions sm ON sm.code = 'security.manage'
 WHERE r.is_system = 1 AND r.code IN ('SUPER_ADMIN', 'ADMIN', 'TENANT_ADMIN');
