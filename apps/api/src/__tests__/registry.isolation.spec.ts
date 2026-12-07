/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';

/**
 * Cross-cutting tenant/workspace isolation for the registry:
 *  - listTenants confines to the active tenant (a true tenant OR a platform admin
 *    on a workspace host); an unconfined platform admin sees all;
 *  - create/update organization cannot graft an org under a parent that lives in
 *    another tenant — enforced for a confined platform admin too, not just a
 *    true tenant (the previous `scope === 'TENANT'` gate skipped it).
 */

const h = vi.hoisted(() => ({
  tenantList: vi.fn(),
  tenantFindById: vi.fn(),
  orgList: vi.fn(),
  orgListByTenant: vi.fn(),
  orgFindByCode: vi.fn(),
  orgFindById: vi.fn(),
  orgCreate: vi.fn(),
  orgUpdate: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  OrganizationRepository: class {
    list = h.orgList;
    listByTenant = h.orgListByTenant;
    findByCode = h.orgFindByCode;
    findById = h.orgFindById;
    create = h.orgCreate;
    update = h.orgUpdate;
  },
  TenantRepository: class {
    list = h.tenantList;
    findById = h.tenantFindById;
  },
  DeviceEmployeeMappingRepository: class {},
}));

const { RegistryService } = await import('../modules/registry/registry.service.js');
const svc = () => new RegistryService({} as any);

const TENANT = { userId: 1, organizationId: 10, tenantId: 11, scope: 'TENANT' as const };
const PLATFORM = { userId: 9, organizationId: 1, tenantId: 3, scope: 'PLATFORM' as const };
const PLATFORM_IN_WS = { ...PLATFORM, workspaceTenantId: 11 } as any;

beforeEach(() => {
  vi.clearAllMocks();
  h.orgList.mockResolvedValue([]);
});

describe('RegistryService.listTenants — active-tenant confinement', () => {
  const tenants = [
    { id: 11, code: 'W', name: 'Workspace', status: 'ACTIVE' },
    { id: 22, code: 'B', name: 'Other', status: 'ACTIVE' },
  ];

  it('a true tenant sees only its own tenant', async () => {
    h.tenantList.mockResolvedValue(tenants);
    const out = await svc().listTenants(TENANT);
    expect(out.map((t) => t.id)).toEqual([11]);
  });

  it('a platform admin on a workspace host sees only that workspace', async () => {
    h.tenantList.mockResolvedValue(tenants);
    const out = await svc().listTenants(PLATFORM_IN_WS);
    expect(out.map((t) => t.id)).toEqual([11]); // not tenant 22
  });

  it('an unconfined platform admin sees all tenants', async () => {
    h.tenantList.mockResolvedValue(tenants);
    const out = await svc().listTenants(PLATFORM);
    expect(out.map((t) => t.id)).toEqual([11, 22]);
  });
});

describe('RegistryService — parent org cannot cross tenants', () => {
  it('createOrganization rejects a parent in another tenant (confined platform admin)', async () => {
    h.orgFindByCode.mockResolvedValue(null);
    h.tenantFindById.mockResolvedValue({ id: 11, code: 'W', name: 'W' });
    h.orgFindById.mockResolvedValue({ id: 99, tenant_id: 22, parent_id: null }); // foreign parent
    await expect(
      svc().createOrganization({ code: 'NEW', name: 'New', parentId: 99 }, PLATFORM_IN_WS),
    ).rejects.toThrow(NotFoundException);
    expect(h.orgCreate).not.toHaveBeenCalled();
  });

  it('updateOrganization rejects re-parenting under another tenant (confined platform admin)', async () => {
    h.orgFindById.mockImplementation(
      async (id: number) =>
        id === 5
          ? { id: 5, tenant_id: 11, parent_id: null } // the org being edited (in workspace)
          : { id: 99, tenant_id: 22, parent_id: null }, // foreign parent
    );
    await expect(svc().updateOrganization(5, { parentId: 99 }, PLATFORM_IN_WS)).rejects.toThrow(
      NotFoundException,
    );
    expect(h.orgUpdate).not.toHaveBeenCalled();
  });
});
