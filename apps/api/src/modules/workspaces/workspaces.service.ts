/* eslint-disable @typescript-eslint/no-explicit-any */
import { Injectable, Inject } from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';
import { type TenantContext } from '../auth/auth.types.js';
import { activeTenantScope } from '../auth/tenant-scope.js';

/**
 * Read-only projection powering the Global Workspace Switcher. It returns ONLY
 * the fields needed to display and select a workspace (name, subdomain, plan,
 * status) — never business data.
 *
 * Authorization is by SCOPE, deliberately distinct from the operational tenant
 * pickers (`RegistryService.listTenants`): the switcher is a NAVIGATION
 * capability, so a platform admin must always see every tenant to switch between
 * them — even while confined to a tenant workspace host for operational data —
 * whereas a tenant user only ever sees their own workspace. A switch itself is
 * re-authorized at mint (issueHandoff) and again by the destination host guard.
 */
export interface WorkspaceItem {
  tenantId: number;
  subdomain: string | null;
  name: string;
  plan: string | null; // plan code (e.g. ENTERPRISE), null when no subscription
  status: string | null; // tenant lifecycle status (ACTIVE | SUSPENDED | …)
}

export interface WorkspaceListResult {
  current: WorkspaceItem | null;
  platformAdmin?: { available: true };
  items: WorkspaceItem[];
  total: number;
  nextOffset: number | null;
}

const SELECT_COLS = `t.id, t.name, t.subdomain, t.status AS tenant_status, p.code AS plan_code`;
const FROM_JOIN = `FROM tenants t
   LEFT JOIN subscriptions s ON s.tenant_id = t.id
   LEFT JOIN plans p ON p.id = s.plan_id`;

@Injectable()
export class WorkspacesService {
  constructor(@Inject(DatabaseClient) private readonly db: DatabaseClient) {}

  public async list(
    ctx: TenantContext,
    q: { search?: string; limit?: number; offset?: number },
  ): Promise<WorkspaceListResult> {
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 100);
    const offset = Math.max(Number(q.offset) || 0, 0);
    const isPlatform = ctx.scope === 'PLATFORM';

    // The workspace the caller is currently operating in (host-resolved).
    const active = activeTenantScope(ctx);
    const currentTenantId = active.all ? null : active.tenantId;
    const current = currentTenantId != null ? await this.projectOne(currentTenantId) : null;

    let items: WorkspaceItem[] = [];
    let total = 0;
    if (isPlatform) {
      // Super admin: every switchable tenant, searchable + server-paginated.
      const many = await this.projectMany(q.search, limit, offset);
      items = many.items;
      total = many.total;
    } else if (ctx.tenantId != null) {
      // Tenant user: only their own workspace (never another tenant's row).
      const own = await this.projectOne(ctx.tenantId);
      if (own) {
        items = [own];
        total = 1;
      }
    }

    return {
      current,
      platformAdmin: isPlatform ? { available: true } : undefined,
      items,
      total,
      nextOffset: isPlatform && offset + items.length < total ? offset + items.length : null,
    };
  }

  private async projectOne(tenantId: number): Promise<WorkspaceItem | null> {
    const rows = (await this.db.query(`SELECT ${SELECT_COLS} ${FROM_JOIN} WHERE t.id = ? LIMIT 1`, [
      tenantId,
    ])) as any[];
    return rows[0] ? this.toItem(rows[0]) : null;
  }

  private async projectMany(
    search: string | undefined,
    limit: number,
    offset: number,
  ): Promise<{ items: WorkspaceItem[]; total: number }> {
    // Only tenants with a subdomain are switchable (they have a workspace host).
    const where: string[] = ['t.subdomain IS NOT NULL'];
    const params: unknown[] = [];
    const term = (search || '').trim();
    if (term) {
      where.push('(t.name LIKE ? OR t.subdomain LIKE ?)');
      const like = `%${term}%`;
      params.push(like, like);
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;

    const countRows = (await this.db.query(
      `SELECT COUNT(*) AS n FROM tenants t ${whereSql}`,
      params,
    )) as Array<{ n: number }>;
    const total = Number(countRows[0]?.n ?? 0);

    const rows = (await this.db.query(
      `SELECT ${SELECT_COLS} ${FROM_JOIN} ${whereSql} ORDER BY t.name ASC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    )) as any[];
    return { items: rows.map((r) => this.toItem(r)), total };
  }

  private toItem(r: any): WorkspaceItem {
    return {
      tenantId: Number(r.id),
      subdomain: r.subdomain ?? null,
      name: String(r.name),
      plan: r.plan_code ?? null,
      status: r.tenant_status ?? null,
    };
  }
}
