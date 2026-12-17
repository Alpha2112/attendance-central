/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DatabaseClient } from '@attendance/database';
import { type AppConfig } from '@attendance/config';
import { CONFIG_TOKEN } from '../config/config.module.js';
import { type AuthUser } from './auth.types.js';
import { ANY_WORKSPACE_KEY } from './decorators.js';

/** Machine-readable code for a platform admin on a tenant host they did not open. */
export const WORKSPACE_SWITCH_REQUIRED = 'WORKSPACE_SWITCH_REQUIRED';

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
 *     is denied (403). A PLATFORM admin is admitted only with a session opened
 *     for THIS workspace through the audited switcher (JWT `ws` claim =
 *     `tenant:{sub}`); a password sign-in made on the tenant's host is denied
 *     (403 WORKSPACE_SWITCH_REQUIRED). Once admitted it also gets the tenant's
 *     home org so new records land in that workspace.
 *   - Admin host (admin.<root>): confine a PLATFORM admin to THEIR OWN tenant, so
 *     the operational pages show only their tenant (cross-tenant oversight lives
 *     in the role-gated Platform Administration pages).
 *   - No workspace (localhost / auth / landing / not via the proxy): in
 *     production a PLATFORM admin is confined to their own tenant (as on the
 *     admin host); in development it stays a no-op (whole-platform localhost view).
 *
 * Workspace headers are trustworthy here because main.ts strips any that the
 * dashboard proxy did not sign (common/proxy-context.ts).
 *
 * Runs after JwtAuthGuard (req.user set), before the handler.
 */
@Injectable()
export class WorkspaceContextGuard implements CanActivate {
  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Optional() @Inject(Reflector) private readonly reflector?: Reflector,
    @Optional() @Inject(CONFIG_TOKEN) private readonly config?: Pick<AppConfig, 'NODE_ENV'>,
  ) {}

  private allowsAnyWorkspace(context: ExecutionContext): boolean {
    if (!this.reflector) return false;
    try {
      return !!this.reflector.getAllAndOverride<boolean>(ANY_WORKSPACE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
    } catch {
      return false;
    }
  }

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, any>; user?: AuthUser }>();
    const user = req.user;
    if (!user) return true; // public / unauthenticated routes

    const hdr = (name: string): string => {
      const v = req.headers[name];
      return (Array.isArray(v) ? v[0] : (v ?? '')).toString().trim().toLowerCase();
    };
    const kind = hdr('x-workspace-kind');

    if (kind === 'admin') {
      // A platform admin on the admin host operates within their own tenant.
      if (user.scope === 'PLATFORM' && user.tenantId != null) {
        user.workspaceTenantId = user.tenantId;
      }
      return true;
    }

    if (kind !== 'tenant') {
      // No verified workspace (central sign-in host, localhost, or a request that
      // did not come through the dashboard proxy). In production a platform
      // admin is then confined to their own tenant, exactly like the admin host,
      // so skipping the proxy can never widen what operational pages return.
      // (Development keeps the unconfined localhost view.)
      if (
        this.config?.NODE_ENV === 'production' &&
        user.scope === 'PLATFORM' &&
        user.tenantId != null
      ) {
        user.workspaceTenantId = user.tenantId;
      }
      return true;
    }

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
      if (rows[0])
        tenant = {
          id: Number(rows[0].id),
          orgId: rows[0].org_id != null ? Number(rows[0].org_id) : null,
        };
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

    // PLATFORM admin: only inside a workspace this session was opened for via
    // the audited switcher. Fails closed when the claim is missing or names a
    // different workspace (e.g. a password sign-in made on this tenant's host).
    if (user.sessionWorkspace !== `tenant:${sub}` && !this.allowsAnyWorkspace(context)) {
      throw new ForbiddenException({
        message:
          'Platform administrators open tenant workspaces from the workspace switcher in the administration workspace.',
        error: WORKSPACE_SWITCH_REQUIRED,
      });
    }

    // PLATFORM admin acting inside a tenant workspace: confine to it, and target
    // its home org so newly created records land in this workspace.
    user.workspaceTenantId = tenant.id;
    if (tenant.orgId != null) user.organizationId = tenant.orgId;
    user.tenantSubdomain = sub;
    return true;
  }
}
