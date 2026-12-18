-- ============================================================================
-- Enterprise Attendance Platform - Migration 042
-- Split the two-step sign-in management permission per action, like the rest of
-- the catalog (one permission per thing a role may do on a page):
--
--   security.view          see the Security page (policy + who has it set up)
--   security.edit_policy   change the workspace two-step sign-in policy
--                          (renamed from security.manage — every role link kept)
--   security.reset_mfa     reset a member's two-step sign-in
--
-- Backward compatible and non-destructive: the old permission row is renamed in
-- place (its id, and so every role assignment, stays), and the new reset
-- permission is granted to exactly the roles that could already reset.
-- ============================================================================

UPDATE permissions
   SET code = 'security.edit_policy',
       name = 'Change Two-step Policy',
       description = 'Choose who in the workspace must use two-step sign-in: nobody, admins, or everyone.',
       action = 'edit'
 WHERE code = 'security.manage';

UPDATE permissions
   SET name = 'View Security',
       description = 'Open the Security page: the two-step sign-in policy and which members have it set up.'
 WHERE code = 'security.view';

INSERT INTO permissions (code, name, description, module, page, action) VALUES
  ('security.reset_mfa', 'Reset Member Two-step Sign-in',
   'Clear a member''s authenticator and recovery codes (with a reason) so they set it up again. Needs a two-step-verified session.',
   'Access Control', 'Security', 'edit')
ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description),
  module = VALUES(module), page = VALUES(page), action = VALUES(action);

-- Whoever could reset before (security.manage, now security.edit_policy) still can.
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT rp.role_id, rm.id
  FROM role_permissions rp
  JOIN permissions ep ON ep.id = rp.permission_id AND ep.code = 'security.edit_policy'
  JOIN permissions rm ON rm.code = 'security.reset_mfa';
