/**
 * The authenticated principal attached to each request by JwtAuthGuard.
 *
 * Tenant context (`organizationId`, `tenantId`, `scope`) is resolved fresh from
 * the database on every request inside AuthService.loadAuthUser — it is NOT read
 * from the JWT — so existing sessions gain tenant isolation without re-login and
 * the token shape is unchanged.
 */
export interface AuthUser {
  id: number;
  email: string;
  fullName: string;
  status: string;
  mustChangePassword: boolean;
  roles: string[]; // role codes
  permissions: string[]; // permission codes
  // --- SaaS multi-tenant context (Phase 1) ---
  organizationId: number; // the user's home organization
  tenantId: number | null; // the tenant that owns the organization (billing/isolation boundary)
  tenantSubdomain?: string | null; // the tenant's workspace subdomain (for host-match checks)
  scope: TenantScope; // PLATFORM = super admin (bypasses isolation); TENANT = confined to tenantId
  // The tenant of the workspace this request is operating in (resolved from the
  // host). When set, operational reads/writes are confined to it even for a
  // PLATFORM admin — so the admin's own-tenant/other-tenant workspaces are
  // isolated, while platform-admin endpoints (role-gated) still see all tenants.
  workspaceTenantId?: number | null;
  // The workspace this session was opened for ('admin' | 'tenant:<subdomain>'),
  // taken from the JWT `ws` claim minted by a handoff exchange. Null for a plain
  // password sign-in. A PLATFORM admin may only act inside a tenant workspace
  // whose subdomain matches it (WorkspaceContextGuard).
  sessionWorkspace?: string | null;
  // Whether this session passed two-step verification (JWT `mfa` claim).
  sessionMfa?: boolean;
  // Server-side session of this request (auth_sessions): its `sid`, and the
  // root id of the sign-in it belongs to (sign-out ends that whole sign-in).
  sessionId?: string | null;
  sessionFamilyId?: number | null;
  // Sessions issued before this (ms) are refused — set when the account is
  // signed out everywhere (two-step reset / turned off).
  sessionsValidAfter?: number | null;
  /**
   * A platform administrator who turned off their own two-step sign-in: exempt
   * from the platform requirement (migration 048).
   */
  mfaOptedOut?: boolean;
  // --- Support impersonation (Phase 6) ---
  // Present only while a platform admin is in a read-only "view as tenant"
  // session. When set, scope/tenantId/organizationId above are overridden to the
  // impersonated tenant (so all existing reads confine to it), while id/email
  // keep the admin's real identity for auditing. Writes are blocked globally.
  impersonation?: ImpersonationInfo | null;
}

/** An active read-only impersonation session resolved per-request. */
export interface ImpersonationInfo {
  sessionId: number;
  tenantId: number; // the tenant being viewed
  tenantName?: string | null;
  adminUserId: number; // the real platform admin behind the session
  expiresAt: string; // ISO timestamp
}

export type TenantScope = 'PLATFORM' | 'TENANT';

/**
 * Request-scoped tenant context derived from the AuthUser. Services use it to
 * scope every query/mutation to the caller's tenant. PLATFORM scope bypasses
 * the tenant predicate (super-admin sees the whole platform).
 */
export interface TenantContext {
  userId: number;
  organizationId: number;
  tenantId: number | null;
  scope: TenantScope;
  /** Active workspace tenant (from the host); confines even PLATFORM when set. */
  workspaceTenantId?: number | null;
}

/** The role code whose holders operate at platform scope (cross-tenant). */
export const PLATFORM_ROLE = 'SUPER_ADMIN';
