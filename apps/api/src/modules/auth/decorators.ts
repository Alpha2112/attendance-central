import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { type AuthUser, type TenantContext } from './auth.types.js';

/** Builds the request-scoped TenantContext from an authenticated principal. */
export function toTenantContext(user: AuthUser): TenantContext {
  return {
    userId: user.id,
    organizationId: user.organizationId,
    tenantId: user.tenantId,
    scope: user.scope,
    workspaceTenantId: user.workspaceTenantId ?? null,
  };
}

/** Marks a route as public — skips authentication entirely (login, health, docs). */
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Declares the permission code(s) a route requires (user must hold them all). */
export const PERMISSIONS_KEY = 'requiredPermissions';
export const RequirePermissions = (...permissions: string[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

/**
 * Marks a write route as callable even while the caller is in a read-only
 * impersonation session (Phase 6). Only the "stop impersonation" route uses
 * this; every other mutation is blocked by ImpersonationReadOnlyGuard.
 */
export const ALLOW_DURING_IMPERSONATION_KEY = 'allowDuringImpersonation';
export const AllowDuringImpersonation = () => SetMetadata(ALLOW_DURING_IMPERSONATION_KEY, true);

/**
 * Lets a route run on any workspace host without the platform-admin workspace
 * binding check in WorkspaceContextGuard. Used only by the routes a session
 * needs to LEAVE a workspace it may not act in: issuing a handoff ticket (the
 * audited switcher / post-login redirect) and signing out.
 */
export const ANY_WORKSPACE_KEY = 'anyWorkspace';
export const AnyWorkspace = () => SetMetadata(ANY_WORKSPACE_KEY, true);

/** Injects the authenticated user attached by JwtAuthGuard. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser | undefined => {
    const req = ctx.switchToHttp().getRequest<{ user?: AuthUser }>();
    return req.user;
  },
);

/**
 * Injects the request-scoped TenantContext derived from the authenticated user.
 * Services use it to confine every query/mutation to the caller's tenant;
 * PLATFORM scope (super admin) bypasses the tenant predicate.
 */
export const CurrentTenant = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): TenantContext | undefined => {
    const req = ctx.switchToHttp().getRequest<{ user?: AuthUser }>();
    return req.user ? toTenantContext(req.user) : undefined;
  },
);
