import { NotFoundException } from '@nestjs/common';
import { type TenantContext } from './auth.types.js';

/**
 * Row-level tenant isolation helpers (SaaS Phase 1).
 *
 * Isolation is enforced on the `tenant_id` column that every core table already
 * carries (backfilled by migration 014). PLATFORM scope (super admin) bypasses
 * the predicate and sees the whole platform; TENANT scope is confined to its
 * own `tenant_id`. A TENANT principal with no resolved tenant is denied all
 * rows (fail-safe), never granted a wildcard.
 */

export interface ScopeFragment {
  /** SQL predicate WITHOUT a leading AND/WHERE, or '' for platform scope. */
  clause: string;
  params: unknown[];
}

/**
 * The effective operational tenant for a request. A workspace host confines even
 * a PLATFORM admin to that tenant (so the admin's own and other tenants'
 * workspaces stay isolated). Without a workspace, PLATFORM sees everything
 * (`all`) and TENANT is confined to its own tenant. Platform-admin endpoints are
 * role-gated and do not go through this.
 */
export function activeTenantScope(ctx: TenantContext): { all: boolean; tenantId: number | null } {
  if (ctx.workspaceTenantId != null) return { all: false, tenantId: ctx.workspaceTenantId };
  if (ctx.scope === 'PLATFORM') return { all: true, tenantId: null };
  return { all: false, tenantId: ctx.tenantId };
}

/**
 * Builds a tenant predicate for the given column (default `tenant_id`). Pass a
 * qualified column (e.g. `d.tenant_id`) when the query joins multiple tables.
 */
export function tenantScope(ctx: TenantContext, column = 'tenant_id'): ScopeFragment {
  const active = activeTenantScope(ctx);
  if (active.all) return { clause: '', params: [] };
  if (active.tenantId == null) {
    // Fail safe: a tenant-scoped caller without a tenant matches nothing.
    return { clause: '1 = 0', params: [] };
  }
  return { clause: `${column} = ?`, params: [active.tenantId] };
}

/**
 * Appends a tenant predicate to an existing WHERE builder. Mutates and returns
 * the arrays so callers can keep their own additional conditions.
 */
export function applyTenantScope(
  ctx: TenantContext,
  where: string[],
  params: unknown[],
  column = 'tenant_id',
): void {
  const frag = tenantScope(ctx, column);
  if (frag.clause) {
    where.push(frag.clause);
    params.push(...frag.params);
  }
}

/** True when the principal may act on a row owned by `rowTenantId`. */
export function ownsTenantRow(ctx: TenantContext, rowTenantId: number | null | undefined): boolean {
  const active = activeTenantScope(ctx);
  if (active.all) return true;
  if (active.tenantId == null) return false;
  return rowTenantId != null && Number(rowTenantId) === active.tenantId;
}

/**
 * Guards a loaded row: throws 404 (not 403, to avoid confirming existence across
 * tenants) when the caller's tenant does not own it.
 */
export function assertTenantOwnership(
  ctx: TenantContext,
  rowTenantId: number | null | undefined,
  notFoundMessage = 'Resource not found',
): void {
  if (!ownsTenantRow(ctx, rowTenantId)) {
    throw new NotFoundException(notFoundMessage);
  }
}

/**
 * The tenant id to stamp on a newly created row. TENANT scope always uses its
 * own tenant (callers cannot create rows in another tenant); PLATFORM may pass
 * an explicit target tenant, falling back to its own context.
 */
export function resolveWriteTenantId(
  ctx: TenantContext,
  requestedTenantId?: number | null,
): number | null {
  // A workspace host confines the write to that tenant (even for PLATFORM).
  if (ctx.workspaceTenantId != null) return ctx.workspaceTenantId;
  if (ctx.scope === 'PLATFORM') return requestedTenantId ?? ctx.tenantId ?? null;
  return ctx.tenantId ?? null;
}
