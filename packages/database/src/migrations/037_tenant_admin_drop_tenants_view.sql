-- `tenants.view` (list the tenant registry) becomes platform-only.
-- A tenant only ever has its own tenant, which it sees through its workspace and
-- Tenant Profile; the registry list is a platform concern. It is now part of
-- PLATFORM_ONLY_PERMISSION_CODES, so TENANT_ADMIN — the ceiling of what any
-- tenant may grant — must no longer hold it, and no tenant-scoped custom role may
-- keep it. Platform roles (SUPER_ADMIN, ADMIN, VIEWER) are unchanged.
-- Additive in schema terms; it only revokes one grant. Idempotent.

DELETE rp FROM role_permissions rp
  JOIN permissions p ON p.id = rp.permission_id AND p.code = 'tenants.view'
  JOIN roles r ON r.id = rp.role_id
 WHERE (r.code = 'TENANT_ADMIN' AND r.is_system = 1 AND r.organization_id IS NULL)
    OR (r.is_system = 0 AND r.organization_id IS NOT NULL);
