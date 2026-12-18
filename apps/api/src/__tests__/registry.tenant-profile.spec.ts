/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';

/**
 * Tenant self-service profile isolation: the page always targets the caller's
 * ACTIVE tenant — a true tenant sees its own, a platform admin on a tenant
 * workspace host manages THAT workspace (not their home tenant), and an
 * unconfined platform admin falls back to their home tenant.
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn(), orgCount: vi.fn() }));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  OrganizationRepository: class {},
  TenantRepository: class {
    organizationCount = h.orgCount;
    list = vi.fn();
  },
  DeviceEmployeeMappingRepository: class {},
}));

const { RegistryService } = await import('../modules/registry/registry.service.js');

const db = { query: h.dbQuery } as any;
const svc = () => new RegistryService(db);

const TENANT = { userId: 1, organizationId: 10, tenantId: 100, scope: 'TENANT' as const };
const PLATFORM = { userId: 9, organizationId: 1, tenantId: 3, scope: 'PLATFORM' as const };
const PLATFORM_IN_WS = { ...PLATFORM, workspaceTenantId: 11 } as any;

function profileRow(id: number) {
  return {
    id,
    code: `T${id}`,
    name: `Tenant ${id}`,
    contact_email: null,
    status: 'ACTIVE',
    created_at: new Date(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.orgCount.mockResolvedValue(0);
});

describe('RegistryService.getTenantProfile — active-tenant scoping', () => {
  it('a true tenant reads its own tenant', async () => {
    h.dbQuery.mockResolvedValue([profileRow(100)]);
    await svc().getTenantProfile(TENANT);
    expect(h.dbQuery.mock.calls[0]![1]).toEqual([100]);
    expect(h.orgCount).toHaveBeenCalledWith(100);
  });

  it('a platform admin on a workspace host reads THAT workspace, not their home tenant', async () => {
    h.dbQuery.mockResolvedValue([profileRow(11)]);
    await svc().getTenantProfile(PLATFORM_IN_WS);
    expect(h.dbQuery.mock.calls[0]![1]).toEqual([11]); // workspace 11, not home 3
    expect(h.orgCount).toHaveBeenCalledWith(11);
  });

  it('an unconfined platform admin falls back to their home tenant', async () => {
    h.dbQuery.mockResolvedValue([profileRow(3)]);
    await svc().getTenantProfile(PLATFORM);
    expect(h.dbQuery.mock.calls[0]![1]).toEqual([3]);
  });

  it('throws when no tenant can be resolved', async () => {
    const NO_TENANT = { ...PLATFORM, tenantId: null } as any;
    await expect(svc().getTenantProfile(NO_TENANT)).rejects.toThrow(NotFoundException);
  });
});

describe('RegistryService.updateTenantProfile — active-tenant scoping', () => {
  it('a platform admin on a workspace host updates THAT workspace tenant', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /UPDATE tenants/i.test(sql) ? {} : [profileRow(11)],
    );
    await svc().updateTenantProfile(PLATFORM_IN_WS, { name: 'Renamed' });
    const upd = h.dbQuery.mock.calls.find((c) => /UPDATE tenants/i.test(c[0]))!;
    // The WHERE id = ? bind (last param) targets the workspace tenant, not home 3.
    expect(upd[1][upd[1].length - 1]).toBe(11);
  });

  it('a true tenant updates its own tenant', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /UPDATE tenants/i.test(sql) ? {} : [profileRow(100)],
    );
    await svc().updateTenantProfile(TENANT, { name: 'Renamed' });
    const upd = h.dbQuery.mock.calls.find((c) => /UPDATE tenants/i.test(c[0]))!;
    expect(upd[1][upd[1].length - 1]).toBe(100);
  });
});
