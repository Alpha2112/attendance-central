/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { of } from 'rxjs';

/**
 * Tenant isolation for the audit trail (SaaS Phase 1):
 *  - every recorded entry is STAMPED with the actor's active tenant + org (so the
 *    per-tenant read filter has something to match);
 *  - query / facets are confined to the caller's tenant; an unconfined platform
 *    admin sees every tenant's;
 *  - getOne returns null (not found) across tenants — for a true tenant AND a
 *    platform admin confined to a workspace host (never bypassed);
 *  - the global interceptor stamps the ACTIVE tenant (workspace wins).
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn() }));

vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));

const { AuditService } = await import('../modules/audit/audit.service.js');
const { AuditInterceptor } = await import('../modules/audit/audit.interceptor.js');
const { AuditController } = await import('../modules/audit/audit.controller.js');
const { NotFoundException } = await import('@nestjs/common');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const db = { query: h.dbQuery } as any;
const makeSvc = () => new AuditService(db, logger);

const TENANT_A = { userId: 1, organizationId: 10, tenantId: 100, scope: 'TENANT' as const };
const PLATFORM = { userId: 9, organizationId: 1, tenantId: 3, scope: 'PLATFORM' as const };
const PLATFORM_IN_WS = { ...PLATFORM, workspaceTenantId: 11 } as any;

const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => vi.clearAllMocks());

describe('AuditService — write stamping', () => {
  it('stamps the supplied tenant + organization on the inserted row', async () => {
    h.dbQuery.mockResolvedValue({});
    makeSvc().record({
      tenantId: 55,
      organizationId: 7,
      actorType: 'USER',
      actorId: 'u1',
      action: 'TEST_ACTION',
    });
    await flush();
    const insert = h.dbQuery.mock.calls.find((c) => /INSERT INTO audit_logs/i.test(c[0]))!;
    expect(insert[1][0]).toBe(55); // tenant_id (was previously hardcoded NULL)
    expect(insert[1][1]).toBe(7); // organization_id
  });

  it('defaults tenant_id to null when none is supplied', async () => {
    h.dbQuery.mockResolvedValue({});
    makeSvc().record({ actorType: 'SYSTEM', actorId: 'sys', action: 'BOOT' });
    await flush();
    const insert = h.dbQuery.mock.calls.find((c) => /INSERT INTO audit_logs/i.test(c[0]))!;
    expect(insert[1][0]).toBeNull();
  });
});

describe('AuditService — read scoping', () => {
  it('query confines a tenant to its own tenant_id', async () => {
    h.dbQuery.mockResolvedValueOnce([{ n: 0 }]).mockResolvedValueOnce([]);
    await makeSvc().query({ page: 1, pageSize: 25 }, TENANT_A);
    const [countSql, countParams] = h.dbQuery.mock.calls[0]!;
    expect(countSql).toMatch(/tenant_id = \?/i);
    expect(countParams).toContain(100);
  });

  it('query is unscoped for an unconfined platform admin', async () => {
    h.dbQuery.mockResolvedValueOnce([{ n: 0 }]).mockResolvedValueOnce([]);
    await makeSvc().query({ page: 1, pageSize: 25 }, PLATFORM);
    const [countSql] = h.dbQuery.mock.calls[0]!;
    expect(countSql).not.toMatch(/tenant_id = \?/i);
  });

  it('facets confines a tenant to its own entries', async () => {
    h.dbQuery.mockResolvedValue([{ v: 'LOGIN' }]);
    await makeSvc().facets(TENANT_A);
    for (const [sql, params] of h.dbQuery.mock.calls) {
      expect(sql).toMatch(/tenant_id = \?/i);
      expect(params).toEqual([100]);
    }
  });

  it('facets is unscoped for an unconfined platform admin', async () => {
    h.dbQuery.mockResolvedValue([{ v: 'LOGIN' }]);
    await makeSvc().facets(PLATFORM);
    for (const [sql, params] of h.dbQuery.mock.calls) {
      expect(sql).not.toMatch(/tenant_id = \?/i);
      expect(params).toEqual([]);
    }
  });
});

describe('AuditService — getOne cross-tenant', () => {
  it('a tenant cannot read another tenant’s entry (null)', async () => {
    h.dbQuery.mockResolvedValue([{ id: 5, tenant_id: 200, action: 'X' }]);
    expect(await makeSvc().getOne(5, TENANT_A)).toBeNull();
  });

  it('a tenant cannot read an untenanted (null) entry', async () => {
    h.dbQuery.mockResolvedValue([{ id: 5, tenant_id: null, action: 'X' }]);
    expect(await makeSvc().getOne(5, TENANT_A)).toBeNull();
  });

  it('a tenant reads its own entry', async () => {
    h.dbQuery.mockResolvedValue([{ id: 5, tenant_id: 100, action: 'X' }]);
    expect(await makeSvc().getOne(5, TENANT_A)).toMatchObject({ id: 5 });
  });

  it('a confined platform admin cannot read outside its workspace (not bypassed)', async () => {
    h.dbQuery.mockResolvedValue([{ id: 5, tenant_id: 200, action: 'X' }]);
    expect(await makeSvc().getOne(5, PLATFORM_IN_WS)).toBeNull();
  });

  it('an unconfined platform admin reads any entry', async () => {
    h.dbQuery.mockResolvedValue([{ id: 5, tenant_id: 200, action: 'X' }]);
    expect(await makeSvc().getOne(5, PLATFORM)).toMatchObject({ id: 5 });
  });
});

describe('GET /audit-logs/:id', () => {
  it('another tenant’s entry is a 404, the same as a missing one', async () => {
    const ctl = new AuditController(makeSvc());
    h.dbQuery.mockResolvedValue([{ id: 5, tenant_id: 200, action: 'X' }]);
    await expect(ctl.getOne('5', TENANT_A)).rejects.toBeInstanceOf(NotFoundException);
    h.dbQuery.mockResolvedValue([]);
    await expect(ctl.getOne('6', TENANT_A)).rejects.toBeInstanceOf(NotFoundException);
    h.dbQuery.mockResolvedValue([{ id: 5, tenant_id: 100, action: 'X' }]);
    expect(await ctl.getOne('5', TENANT_A)).toMatchObject({ id: 5 });
  });
});

describe('AuditInterceptor — stamps the active tenant', () => {
  function run(user: any) {
    const record = vi.fn();
    const interceptor = new AuditInterceptor({ record } as any);
    const req = { method: 'POST', url: '/devices', headers: {}, user };
    const ctx = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => req }),
    } as any;
    const next = { handle: () => of({ id: 42 }) } as any;
    return new Promise<any>((resolve) => {
      interceptor.intercept(ctx, next).subscribe({
        complete: () => resolve(record.mock.calls[0]?.[0]),
      });
    });
  }

  it('stamps a tenant user with its own tenant', async () => {
    const entry = await run({
      id: 1,
      email: 'a@x',
      organizationId: 10,
      tenantId: 100,
      scope: 'TENANT',
      roles: ['TENANT_ADMIN'],
    });
    expect(entry.tenantId).toBe(100);
    expect(entry.organizationId).toBe(10);
  });

  it('stamps a workspace-confined platform admin with the workspace tenant', async () => {
    const entry = await run({
      id: 9,
      email: 'super@x',
      organizationId: 20,
      tenantId: 3,
      scope: 'PLATFORM',
      workspaceTenantId: 11,
      roles: ['SUPER_ADMIN'],
    });
    expect(entry.tenantId).toBe(11); // workspace wins over home tenant
    expect(entry.organizationId).toBe(20);
  });
});
