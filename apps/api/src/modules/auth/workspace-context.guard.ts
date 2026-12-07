/* eslint-disable @typescript-eslint/no-explicit-any */
import { Injectable, CanActivate, ExecutionContext, ForbiddenException, Inject } from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';
import { type AuthUser } from './auth.types.js';

/**
 * Binds a request to the tenant workspace named by its host (Tenant Workspaces).
 *
 * The dashboard proxy forwards `x-workspace-kind` (tenant | admin | …) and, for a
 * tenant subdomain, `x-workspace-subdomain`. This guard sets `workspaceTenantId`
 * so operational reads/writes are confined to the workspace's tenant — even for a
 * PLATFORM super admin — while `scope` stays unchanged so role-gated platform
 * endpoints keep working.
 *
 *   - Tenant host ({sub}.<root>): confine to that tenant. A TENANT user not in it
 *     is denied (403). A PLATFORM admin also gets its home org set so new records
 *     land in that workspace.
 *   - Admin host (admin.<root>): confine a PLATFORM admin to THEIR OWN tenant, so
 *     the operational pages show only their tenant (cross-tenant oversight lives
 *     in the role-gated Platform Administration pages).
 *   - No workspace (localhost / auth / landing): no-op — behavior is unchanged,
 *     so a super admin on localhost still sees the whole platform.
 *
 * Runs after JwtAuthGuard (req.user set), before the handler.
 */
@Injectable()
export class WorkspaceContextGuard implements CanActivate {
  constructor(@Inject(DatabaseClient) private readonly db: DatabaseClient) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, any>; user?: AuthUser }>();
    const user = req.user;
    if (!user) return true; // public / unauthenticated routes

    const hdr = (name: string): string => {
      const v = req.headers[name];
      return (Array.isArray(v) ? v[0] : v ?? '').toString().trim().toLowerCase();
    };
    const kind = hdr('x-workspace-kind');

    if (kind === 'admin') {
      // A platform admin on the admin host operates within their own tenant.
      if (user.scope === 'PLATFORM' && user.tenantId != null) {
        user.workspaceTenantId = user.tenantId;
      }
      return true;
    }

    if (kind !== 'tenant') return true; // localhost / auth / landing / unknown

    const sub = hdr('x-workspace-subdomain');
    if (!sub) return true;

    let tenant: { id: number; orgId: number | null } | null = null;
    try {
      const rows = (await this.db.query(
        `SELECT t.id,
                (SELECT o.id FROM organizations o WHERE o.tenant_id = t.id ORDER BY o.id ASC LIMIT 1) AS org_id
           FROM tenants t WHERE t.subdomain = ? LIMIT 1`,
        [sub],
      )) as Array<{ id: number; org_id: number | null }>;
      if (rows[0]) tenant = { id: Number(rows[0].id), orgId: rows[0].org_id != null ? Number(rows[0].org_id) : null };
    } catch {
      return true; // never block auth on a lookup hiccup
    }
    if (!tenant) return true; // unknown workspace — the page gate handles UX

    if (user.scope === 'TENANT') {
      if (user.tenantId !== tenant.id) {
        throw new ForbiddenException('You do not have access to this workspace.');
      }
      user.workspaceTenantId = tenant.id;
      return true;
    }

    // PLATFORM admin acting inside a tenant workspace: confine to it, and target
    // its home org so newly created records land in this workspace.
    user.workspaceTenantId = tenant.id;
    if (tenant.orgId != null) user.organizationId = tenant.orgId;
    user.tenantSubdomain = sub;
    return true;
  }
}
