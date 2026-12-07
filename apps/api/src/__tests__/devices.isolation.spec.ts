import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';

/**
 * Service-level tenant isolation for devices (SaaS Phase 1): a tenant lists and
 * reads only its own devices; a super-admin (platform) sees all; cross-tenant
 * reads are 404. DB + repos are mocked — the concern is the scoping behaviour.
 */

const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  repoFindById: vi.fn(),
  repoFindAll: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  DeviceRepository: class {
    findById = h.repoFindById;
    findAll = h.repoFindAll;
    findByOrgAndCode = vi.fn();
    create = vi.fn();
    update = vi.fn();
    delete = vi.fn();
  },
  OrganizationRepository: class {
    findById = vi.fn();
    findByCode = vi.fn();
  },
}));
vi.mock('@attendance/adapter-hikvision', () => ({ HikvisionDeviceAdapter: class {} }));
vi.mock('@attendance/adapter-zkteco', () => ({ ZKTecoDeviceAdapter: class {} }));
vi.mock('@attendance/adapter-suprema', () => ({ SupremaDeviceAdapter: class {} }));
vi.mock('@attendance/contracts', () => ({
  DeviceStatus: { ONLINE: 'ONLINE', OFFLINE: 'OFFLINE' },
}));

const { DevicesService } = await import('../modules/devices/devices.service.js');

/* eslint-disable @typescript-eslint/no-explicit-any */
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const db = { query: h.dbQuery } as any;
const entitlements = {
  assertCanAddDevice: vi.fn(),
  assertDeviceModelAllowed: vi.fn(),
} as any;
/* eslint-enable @typescript-eslint/no-explicit-any */

const TENANT_A = { userId: 1, organizationId: 10, tenantId: 100, scope: 'TENANT' as const };
const PLATFORM = { userId: 9, organizationId: 1, tenantId: 1, scope: 'PLATFORM' as const };

beforeEach(() => vi.clearAllMocks());

describe('DevicesService tenant isolation', () => {
  it('lists only the caller tenant’s devices (scoped SQL)', async () => {
    h.dbQuery.mockResolvedValue([{ id: 1, tenant_id: 100 }]);
    const svc = new DevicesService(db, logger, entitlements);
    const rows = await svc.findAll(TENANT_A);

    expect(rows).toHaveLength(1);
    // Went through the tenant-scoped query, not the unscoped repo.findAll().
    expect(h.repoFindAll).not.toHaveBeenCalled();
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(sql).toMatch(/tenant_id = \?/i);
    expect(params).toEqual([100]);
  });

  it('platform scope sees the whole fleet (unscoped)', async () => {
    h.repoFindAll.mockResolvedValue([{ id: 1 }, { id: 2 }]);
    const svc = new DevicesService(db, logger, entitlements);
    const rows = await svc.findAll(PLATFORM);

    expect(rows).toHaveLength(2);
    expect(h.repoFindAll).toHaveBeenCalledTimes(1);
    expect(h.dbQuery).not.toHaveBeenCalled();
  });

  it('a tenant cannot read another tenant’s device (404)', async () => {
    h.repoFindById.mockResolvedValue({ id: 7, tenant_id: 200 }); // belongs to tenant 200
    const svc = new DevicesService(db, logger, entitlements);
    await expect(svc.findById(7, TENANT_A)).rejects.toThrow(NotFoundException);
  });

  it('a tenant can read its own device', async () => {
    h.repoFindById.mockResolvedValue({ id: 7, tenant_id: 100 });
    const svc = new DevicesService(db, logger, entitlements);
    await expect(svc.findById(7, TENANT_A)).resolves.toMatchObject({ id: 7 });
  });

  it('platform can read any device', async () => {
    h.repoFindById.mockResolvedValue({ id: 7, tenant_id: 200 });
    const svc = new DevicesService(db, logger, entitlements);
    await expect(svc.findById(7, PLATFORM)).resolves.toMatchObject({ id: 7 });
  });
});

describe('DevicesService write isolation (update/delete)', () => {
  it('a tenant cannot delete another tenant’s device (404)', async () => {
    h.repoFindById.mockResolvedValue({ id: 7, tenant_id: 200 });
    const svc = new DevicesService(db, logger, entitlements);
    await expect(svc.delete(7, TENANT_A)).rejects.toThrow(NotFoundException);
  });

  it('a tenant cannot update another tenant’s device (404)', async () => {
    h.repoFindById.mockResolvedValue({ id: 7, tenant_id: 200 });
    const svc = new DevicesService(db, logger, entitlements);
    await expect(svc.update(7, { name: 'x' } as any, TENANT_A)).rejects.toThrow(NotFoundException);
  });
});
