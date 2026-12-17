/**
 * Permissions that are platform-only by design: they are what separates the
 * platform (super admin) from a tenant. TENANT_ADMIN — whose permission set is
 * the ceiling of what any tenant may grant or assign — is seeded as "every
 * permission EXCEPT these", and the API refuses to add any of them to the shared
 * TENANT_ADMIN role (that would hand every tenant admin platform powers).
 *
 * Single source of truth for the RBAC seed and the roles service.
 */
export const PLATFORM_ONLY_PERMISSION_CODES: readonly string[] = [
  // Tenant provisioning / management is a platform (super-admin) operation.
  // `tenants.view` lists the tenant registry — a tenant only ever has its own
  // tenant, which it sees through its workspace/profile, so it is platform-only.
  'tenants.view',
  'tenants.create',
  'tenants.edit',
  'tenants.delete',
  'tenants.provision',
  'tenants.verify',
  'tenants.suspend',
  'tenants.manage',
  // Subscription plan administration is platform-only.
  'plans.view',
  'plans.create',
  'plans.edit',
  'plans.delete',
  'subscriptions.manage',
  // Super-Admin Platform (Phase 6) oversight is platform-only.
  'platform.analytics',
  'platform.audit',
  'platform.health',
  'platform.settings',
  'platform.impersonate',
  // Workspace switching is a super-admin-only platform power.
  'workspaces.switch',
  // Infrastructure settings are platform-only.
  'settings.view',
];
