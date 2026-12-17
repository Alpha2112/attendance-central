/**
 * SQL predicate matching THE platform-managed TENANT_ADMIN role — the role whose
 * permission set defines what a tenant may grant/assign. Matching on the code
 * alone would let any role that ever shared the code (e.g. a tenant-owned role,
 * should code uniqueness ever be relaxed) widen that set, so the predicate also
 * requires the global system role: is_system = 1 AND organization_id IS NULL.
 */
export const tenantAdminRoleMatch = (alias: string): string =>
  `${alias}.code = 'TENANT_ADMIN' AND ${alias}.is_system = 1 AND ${alias}.organization_id IS NULL`;
