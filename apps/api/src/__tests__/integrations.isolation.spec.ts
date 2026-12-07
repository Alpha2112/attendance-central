/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';

/**
 * Service-level tenant isolation for Integrations & Outbox (SaaS Phase 1):
 *  - list / stats are confined to the caller's tenant (and its outbox + delivery
 *    rows, which are scoped through their parent organization / integration);
 *  - a cross-tenant detail / update / delete / test is a 404 (never reveals the
 *    row's existence, never mutates it);
 *  - a platform admin confined to a workspace host creates integrations in that
 *    workspace's org + tenant, not the legacy default org;
 *  - an unconfined platform admin sees the whole platform.
 *
 * The DatabaseClient is mocked, so the concern is purely the scoping behaviour.
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn() }));

vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));
vi.mock('@attendance/integration', () => ({
  WebhookSigner: class {
    hmacSecret = () => 'secret';
    sign = () => ({ header: 'sig' });
  },
}));

const { IntegrationsService } = await import('../modules/integrations/integrations.service.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const db = { query: h.dbQuery } as any;
const makeSvc = () => new IntegrationsService(db, logger);

const TENANT_A = { userId: 1, organizationId: 10, tenantId: 100, scope: 'TENANT' as const };
const PLATFORM = { userId: 9, organizationId: 1, tenantId: 3, scope: 'PLATFORM' as const };
// A platform admin acting inside tenant 11's workspace host (guard points
// organizationId at that workspace's home org, here 20).
const PLATFORM_IN_WS = {
  userId: 9,
  organizationId: 20,
  tenantId: 3,
  scope: 'PLATFORM' as const,
  workspaceTenantId: 11,
};

beforeEach(() => vi.clearAllMocks());

describe('IntegrationsService — list/stats scoping', () => {
  it('list scopes to the caller tenant', async () => {
    h.dbQuery.mockResolvedValue([]);
    await makeSvc().list(TENANT_A);
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(sql).toMatch(/i\.tenant_id = \?/i);
    expect(params).toEqual([100]);
  });

  it('list is unscoped for an unconfined platform admin', async () => {
    h.dbQuery.mockResolvedValue([]);
    await makeSvc().list(PLATFORM);
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(sql).not.toMatch(/tenant_id/i);
    expect(params).toEqual([]);
  });

  it('stats scopes backlog + deliveries + endpoints through each parent', async () => {
    h.dbQuery.mockResolvedValue([{ n: 0, total: 0, success: 0, avg_latency: 0 }]);
    await makeSvc().stats(TENANT_A);
    const [backlog, delivery, endpoints] = h.dbQuery.mock.calls;
    // backlog: outbox_events has no tenant_id → scope via its organization.
    expect(backlog![0]).toMatch(/outbox_events/i);
    expect(backlog![0]).toMatch(/organizations WHERE tenant_id = \?/i);
    expect(backlog![1]).toEqual([100]);
    // deliveries: delivery_attempts only has integration_id → scope via it.
    expect(delivery![0]).toMatch(/delivery_attempts/i);
    expect(delivery![0]).toMatch(/integrations WHERE tenant_id = \?/i);
    expect(delivery![1]).toEqual([100]);
    // active endpoints: integrations.tenant_id directly.
    expect(endpoints![0]).toMatch(/tenant_id = \?/i);
    expect(endpoints![1]).toEqual([100]);
  });

  it('stats is unscoped for an unconfined platform admin', async () => {
    h.dbQuery.mockResolvedValue([{ n: 0, total: 0, success: 0, avg_latency: 0 }]);
    await makeSvc().stats(PLATFORM);
    const [backlog, delivery, endpoints] = h.dbQuery.mock.calls;
    expect(backlog![0]).not.toMatch(/WHERE tenant_id|organizations WHERE/i);
    expect(backlog![1]).toEqual([]);
    expect(delivery![0]).not.toMatch(/integrations WHERE tenant_id/i);
    expect(delivery![1]).toEqual([]);
    expect(endpoints![1]).toEqual([]);
  });
});

describe('IntegrationsService — cross-tenant read/write is 404', () => {
  it('getDetail of a foreign (or missing) integration throws 404 via scoped getRow', async () => {
    h.dbQuery.mockResolvedValue([]); // scoped SELECT finds nothing for this tenant
    await expect(makeSvc().getDetail(7, TENANT_A)).rejects.toThrow(NotFoundException);
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(sql).toMatch(/WHERE id = \?.*tenant_id = \?/is);
    expect(params).toEqual([7, 100]);
  });

  it('update of a foreign integration throws 404 and never issues an UPDATE', async () => {
    h.dbQuery.mockResolvedValue([]); // getRow finds nothing
    await expect(makeSvc().update(7, { name: 'x' } as any, TENANT_A)).rejects.toThrow(
      NotFoundException,
    );
    expect(h.dbQuery.mock.calls.every((c) => !/UPDATE integrations/i.test(c[0]))).toBe(true);
  });

  it('remove of a foreign integration throws 404 and never issues a DELETE', async () => {
    h.dbQuery.mockResolvedValue([]); // getRow finds nothing
    await expect(makeSvc().remove(7, TENANT_A)).rejects.toThrow(NotFoundException);
    expect(h.dbQuery.mock.calls.every((c) => !/DELETE FROM integrations/i.test(c[0]))).toBe(true);
  });

  it('testDispatch of a foreign integration throws 404 (no signing key leak)', async () => {
    h.dbQuery.mockResolvedValue([]); // getRow finds nothing
    await expect(makeSvc().testDispatch(7, TENANT_A)).rejects.toThrow(NotFoundException);
  });

  it('remove of an OWNED integration proceeds to DELETE', async () => {
    h.dbQuery
      .mockResolvedValueOnce([{ id: 7, tenant_id: 100 }]) // getRow: owned
      .mockResolvedValue({}); // DELETE
    const res = await makeSvc().remove(7, TENANT_A);
    expect(res).toEqual({ success: true });
    expect(
      h.dbQuery.mock.calls.some((c) => /DELETE FROM integrations WHERE id = \?/i.test(c[0])),
    ).toBe(true);
  });
});

describe('IntegrationsService — create stamps the active workspace', () => {
  function findInsert() {
    return h.dbQuery.mock.calls.find((c) => /INSERT INTO integrations/i.test(c[0]));
  }

  it('a platform admin confined to a workspace writes that workspace org + tenant', async () => {
    h.dbQuery.mockResolvedValue({ insertId: 99 });
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 99 });
    await svc.create({ name: 'W', endpointUrl: 'https://x' } as any, PLATFORM_IN_WS);
    const insert = findInsert()!;
    expect(insert[1][0]).toBe(20); // organization_id = workspace org (not legacy ORG_ID=1)
    expect(insert[1][1]).toBe(11); // tenant_id = workspaceTenantId
  });

  it('a true tenant writes its own org + tenant', async () => {
    h.dbQuery.mockResolvedValue({ insertId: 99 });
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 99 });
    await svc.create({ name: 'W', endpointUrl: 'https://x' } as any, TENANT_A);
    const insert = findInsert()!;
    expect(insert[1][0]).toBe(10); // organization_id = tenant's org
    expect(insert[1][1]).toBe(100); // tenant_id = tenant's tenant
  });

  it('an unconfined platform admin falls back to the legacy default org', async () => {
    h.dbQuery.mockResolvedValue({ insertId: 99 });
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 99 });
    await svc.create({ name: 'W', endpointUrl: 'https://x' } as any, PLATFORM);
    const insert = findInsert()!;
    expect(insert[1][0]).toBe(1); // organization_id = ORG_ID
  });
});
