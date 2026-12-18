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
  bindToConnection: (conn: unknown) => conn,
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
vi.mock('@attendance/adapter-anviz', () => ({ AnvizDeviceAdapter: class {} }));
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
  activeViolation: vi.fn().mockResolvedValue(null),
  deviceAddViolation: vi.fn().mockResolvedValue(null),
  deviceModelViolation: vi.fn().mockResolvedValue(null),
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- partial DTO fixture
    await expect(svc.update(7, { name: 'x' } as any, TENANT_A)).rejects.toThrow(NotFoundException);
  });
});

describe('collection mode is system-decided (client value ignored)', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any -- partial DTO fixtures */
  it('an update ignores a client-supplied mode; a vendor change re-derives it', async () => {
    h.repoFindById.mockResolvedValue({ id: 7, tenant_id: 100, vendor: 'HIKVISION', metadata: {} });
    const svc: any = new DevicesService(db, logger, entitlements);
    await svc.update(7, { name: 'x', connectionMode: 'PULL' }, TENANT_A);
    expect(svc.deviceRepo.update.mock.calls[0][1].connectionMode).toBeUndefined();
    await svc.update(7, { vendor: 'suprema', connectionMode: 'PUSH' }, TENANT_A);
    expect(svc.deviceRepo.update.mock.calls[1][1].connectionMode).toBe('REALTIME');
  });
  /* eslint-enable @typescript-eslint/no-explicit-any */
});

describe('probe-settings (edit-mode Test Connection)', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any -- partial DTO fixtures */
  const stored = {
    id: 7,
    tenant_id: 100,
    vendor: 'HIKVISION',
    device_code: 'DEV-1',
    name: 'Gate',
    host: '10.0.0.5',
    port: 80,
    metadata: { username: 'admin', password: 'stored-secret', useHttps: false },
  };

  it('a blank password falls back to the stored one; typed fields win', async () => {
    h.repoFindById.mockResolvedValue(stored);
    const svc: any = new DevicesService(db, logger, entitlements);
    const probe = vi.spyOn(svc, 'probeDevice').mockResolvedValue({ success: true });
    await svc.probeEditedSettings(7, { host: '10.0.0.9', password: '' }, TENANT_A);
    const arg = probe.mock.calls[0]![0] as any;
    expect(arg.password).toBe('stored-secret');
    expect(arg.host).toBe('10.0.0.9');
    expect(arg.username).toBe('admin');
    expect(arg.deviceCode).toBe('DEV-1');
  });

  it('a typed password overrides the stored one', async () => {
    h.repoFindById.mockResolvedValue(stored);
    const svc: any = new DevicesService(db, logger, entitlements);
    const probe = vi.spyOn(svc, 'probeDevice').mockResolvedValue({ success: true });
    await svc.probeEditedSettings(7, { password: 'new-secret' }, TENANT_A);
    expect((probe.mock.calls[0]![0] as any).password).toBe('new-secret');
  });

  it('another tenant’s device is 404 and never probed', async () => {
    h.repoFindById.mockResolvedValue({ ...stored, tenant_id: 200 });
    const svc: any = new DevicesService(db, logger, entitlements);
    const probe = vi.spyOn(svc, 'probeDevice');
    await expect(svc.probeEditedSettings(7, {}, TENANT_A)).rejects.toThrow(NotFoundException);
    expect(probe).not.toHaveBeenCalled();
  });
  /* eslint-enable @typescript-eslint/no-explicit-any */
});
