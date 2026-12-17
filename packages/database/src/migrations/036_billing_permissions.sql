-- Tenant billing permissions (additive, idempotent).
--   billing.view   — open Billing & Plans for your own workspace.
--   billing.manage — change the plan: subscribe/pay (sandbox), plan requests,
--                    activation-code redemption.
-- Before this, /billing was gated by `dashboard.view` and every billing action
-- by authentication alone. To avoid removing anyone's visibility, every role that
-- holds `dashboard.view` today also gets `billing.view`. `billing.manage` goes
-- only to the administrative system roles; custom tenant roles must be granted
-- it explicitly on /roles. Re-running `seed:rbac` produces the same grants.

INSERT INTO permissions (code, name, description, module, page, action) VALUES
  ('billing.view', 'View Billing',
   'Open Billing & Plans — current plan, usage and limits, payment history, invoices, activation codes and plan requests for your own workspace.',
   'Billing', 'Billing & Plans', 'view'),
  ('billing.manage', 'Manage Billing',
   'Change the workspace plan: subscribe/pay (sandbox), submit, withdraw or answer plan-change requests, and redeem activation codes.',
   'Billing', 'Billing & Plans', 'manage')
ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description),
  module = VALUES(module), page = VALUES(page), action = VALUES(action);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT rp.role_id, bv.id
  FROM role_permissions rp
  JOIN permissions dv ON dv.id = rp.permission_id AND dv.code = 'dashboard.view'
  JOIN permissions bv ON bv.code = 'billing.view';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, bm.id
  FROM roles r
  JOIN permissions bm ON bm.code = 'billing.manage'
 WHERE r.is_system = 1 AND r.code IN ('SUPER_ADMIN', 'ADMIN', 'TENANT_ADMIN');
