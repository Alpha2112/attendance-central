/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';

/**
 * Tenant isolation for the Organizations registry: a workspace only ever lists /
 * mutates its own organizations, even a platform admin confined to a workspace
 * host; an unconfined platform admin may filter by the requested tenantId.
 */
const h = vi.hoisted(() => ({
  listByTenant: vi.fn(),
  list: vi.fn(),
  findById: vi.fn(),
  del: vi.fn(),
  tenantList: vi.fn(),
  countByOrganization: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  OrganizationRepository: class {
    listByTenant = h.listByTenant;
    list = h.list;
    findById = h.findById;
    delete = h.del;
  },
  TenantRepository: class {
    list = h.tenantList;
  },
  DeviceEmployeeMappingRepository: class {
    countByOrganization = h.countByOrganization;
  },
}));

const { RegistryService } = await import('../modules/registry/registry.service.js');

const svc = () => new RegistryService({} as any);
const TENANT = { userId: 1, scope: 'TENANT', tenantId: 100, organizationId: 5 } as any;
const PLATFORM = { userId: 1, scope: 'PLATFORM', tenantId: 3, organizationId: 1 } as any;
const PLATFORM_IN_WS = { ...PLATFORM, workspaceTenantId: 11 } as any;

beforeEach(() => {
  vi.clearAllMocks();
  h.list.mockResolvedValue([]);
  h.listByTenant.mockResolvedValue([]);
  h.tenantList.mockResolvedValue([]);
});

describe('RegistryService organization isolation', () => {
  it('a tenant lists only its own orgs, ignoring a requested tenantId', async () => {
    await svc().listOrganizations(999, TENANT);
    expect(h.listByTenant).toHaveBeenCalledWith(100);
  });

  it('a platform admin confined to a workspace lists only that workspace', async () => {
    await svc().listOrganizations(999, PLATFORM_IN_WS);
    expect(h.listByTenant).toHaveBeenCalledWith(11);
  });

  it('an unconfined platform admin may filter by the requested tenantId', async () => {
    await svc().listOrganizations(42, PLATFORM);
    expect(h.listByTenant).toHaveBeenCalledWith(42);
  });

  it('a tenant cannot delete another tenant’s org (404)', async () => {
    h.findById.mockResolvedValue({ id: 7, tenant_id: 200 });
    await expect(svc().deleteOrganization(7, TENANT)).rejects.toThrow(NotFoundException);
    expect(h.del).not.toHaveBeenCalled();
  });
});
