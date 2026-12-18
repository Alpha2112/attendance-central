/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Global Workspace Switcher — list projection authorization.
 *  - a platform admin sees EVERY switchable tenant (+ platformAdmin), searchable
 *    and paginated, even while confined to a workspace host (navigation is a
 *    scope capability, not operational tenant data);
 *  - a tenant user sees ONLY their own workspace and never the platform entry;
 *  - the response carries the caller's current workspace projection.
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn() }));
vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));

const { WorkspacesService } = await import('../modules/workspaces/workspaces.service.js');

const db = { query: h.dbQuery } as any;
const svc = () => new WorkspacesService(db);

const PLATFORM = { userId: 1, organizationId: 1, tenantId: 3, scope: 'PLATFORM' as const };
const PLATFORM_IN_WS = { ...PLATFORM, workspaceTenantId: 11 } as any;
const TENANT = { userId: 2, organizationId: 10, tenantId: 100, scope: 'TENANT' as const };

function tRow(id: number, sub: string, plan: string | null, status = 'ACTIVE') {
  return { id, name: `T${id}`, subdomain: sub, tenant_status: status, plan_code: plan };
}

beforeEach(() => vi.clearAllMocks());

describe('WorkspacesService.list — platform admin', () => {
  it('returns every tenant + platformAdmin, with plan/status and pagination', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/COUNT\(\*\)/i.test(sql)) return [{ n: 2 }];
      if (/WHERE t\.id = \?/i.test(sql)) return [tRow(3, 'techive', 'ENTERPRISE')]; // current
      return [tRow(11, 'acme', 'ENTERPRISE'), tRow(22, 'globex', 'PRO')]; // list
    });
    const out = await svc().list(PLATFORM, { limit: 50, offset: 0 });
    expect(out.platformAdmin).toEqual({ available: true });
    expect(out.items.map((i) => i.subdomain)).toEqual(['acme', 'globex']);
    expect(out.items[0]).toMatchObject({ tenantId: 11, plan: 'ENTERPRISE', status: 'ACTIVE' });
    expect(out.total).toBe(2);
  });

  it('a platform admin confined to a workspace STILL sees all tenants (navigation capability)', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/COUNT\(\*\)/i.test(sql)) return [{ n: 3 }];
      if (/WHERE t\.id = \?/i.test(sql)) return [tRow(11, 'acme', 'ENTERPRISE')]; // current = workspace
      return [tRow(11, 'acme', 'ENTERPRISE'), tRow(22, 'globex', 'PRO'), tRow(33, 'initech', null)];
    });
    const out = await svc().list(PLATFORM_IN_WS, {});
    expect(out.items).toHaveLength(3);
    expect(out.current?.tenantId).toBe(11);
  });

  it('passes the search term as LIKE params and only lists tenants with a subdomain', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /COUNT\(\*\)/i.test(sql) ? [{ n: 0 }] : [],
    );
    await svc().list(PLATFORM, { search: 'glob' });
    const listCall = h.dbQuery.mock.calls.find(
      (c) => /ORDER BY t\.name/i.test(c[0]) && /subdomain IS NOT NULL/i.test(c[0]),
    )!;
    expect(listCall[0]).toMatch(/t\.name LIKE \? OR t\.subdomain LIKE \?/i);
    expect(listCall[1]).toEqual(['%glob%', '%glob%', 50, 0]);
  });

  it('computes nextOffset when more pages remain', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/COUNT\(\*\)/i.test(sql)) return [{ n: 120 }];
      if (/WHERE t\.id = \?/i.test(sql)) return [];
      return Array.from({ length: 50 }, (_, i) => tRow(i + 1, `t${i}`, 'PRO'));
    });
    const out = await svc().list(PLATFORM, { limit: 50, offset: 0 });
    expect(out.nextOffset).toBe(50);
  });
});

describe('WorkspacesService.list — tenant user', () => {
  it('returns only the caller’s own workspace and no platform entry', async () => {
    h.dbQuery.mockImplementation(async () => [tRow(100, 'acme', 'PRO')]);
    const out = await svc().list(TENANT, {});
    expect(out.platformAdmin).toBeUndefined();
    expect(out.items).toHaveLength(1);
    expect(out.items[0]!.tenantId).toBe(100);
    // Never issued the all-tenants list query (no COUNT / subdomain filter).
    expect(h.dbQuery.mock.calls.some((c) => /COUNT\(\*\)/i.test(c[0]))).toBe(false);
    expect(h.dbQuery.mock.calls.every((c) => !/subdomain IS NOT NULL/i.test(c[0]))).toBe(true);
  });

  it('current reflects the tenant’s own workspace', async () => {
    h.dbQuery.mockImplementation(async () => [tRow(100, 'acme', 'PRO')]);
    const out = await svc().list(TENANT, {});
    expect(out.current?.tenantId).toBe(100);
  });
});
