/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';

/**
 * Tenant isolation for the on-demand terminal sync endpoints
 * (POST /punches/sync and POST /punches/sync/:deviceId). Regression guard for a
 * cross-tenant leak: these used to load ANY tenant's device by id and return an
 * unscoped live feed (other tenants' punches).
 */
const h = vi.hoisted(() => ({
  findById: vi.fn(),
  findByOrgAndCode: vi.fn(),
  findAll: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  DeviceRepository: class {
    findById = h.findById;
    findByOrgAndCode = h.findByOrgAndCode;
    findAll = h.findAll;
  },
  AttendanceLogRepository: class {},
  DeviceEmployeeMappingRepository: class {},
  OutboxRepository: class {},
  runInTransaction: async (_db: unknown, fn: (c: unknown) => unknown) => fn({}),
}));
vi.mock('@attendance/adapter-hikvision', () => ({ ISAPIClient: class {} }));
vi.mock('@attendance/adapter-suprema', () => ({ SupremaDeviceAdapter: class {} }));

const { PunchesService } = await import('../modules/punches/punches.service.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const db = { query: vi.fn().mockResolvedValue([]) } as any;
const kafka = { publish: vi.fn() } as any;

const DEV_T11 = {
  id: 7,
  device_code: 'DEV-A',
  vendor: 'HIKVISION',
  organization_id: 21,
  tenant_id: 11,
};
const DEV_T12 = {
  id: 8,
  device_code: 'DEV-B',
  vendor: 'HIKVISION',
  organization_id: 22,
  tenant_id: 12,
};

const TENANT_11 = { userId: 9, scope: 'TENANT', tenantId: 11, organizationId: 21 } as any;
const SYNC_OK = {
  success: true,
  syncedCount: 1,
  newCount: 1,
  duplicateCount: 0,
  deviceCode: 'DEV-A',
  events: [],
};

beforeEach(() => vi.clearAllMocks());

describe('syncFromDevice — tenant isolation', () => {
  it("404s on another tenant's device (by numeric id) without touching it", async () => {
    const svc = new PunchesService(db, logger, kafka, { activeViolation: async () => null } as any);
    const run = vi.spyOn(svc as any, 'runDeviceSync');
    h.findById.mockResolvedValue(DEV_T12);

    await expect(svc.syncFromDevice('8', TENANT_11)).rejects.toThrow(NotFoundException);
    expect(run).not.toHaveBeenCalled();
  });

  it('resolves a device CODE within the caller organization, not org 1', async () => {
    const svc = new PunchesService(db, logger, kafka, { activeViolation: async () => null } as any);
    vi.spyOn(svc as any, 'runDeviceSync').mockResolvedValue(SYNC_OK);
    h.findById.mockResolvedValue(null);
    h.findByOrgAndCode.mockResolvedValue(DEV_T11);

    await svc.syncFromDevice('DEV-A', TENANT_11);
    expect(h.findByOrgAndCode).toHaveBeenCalledWith(21, 'DEV-A');
  });

  it("syncs the caller's own device", async () => {
    const svc = new PunchesService(db, logger, kafka, { activeViolation: async () => null } as any);
    const run = vi.spyOn(svc as any, 'runDeviceSync').mockResolvedValue(SYNC_OK);
    h.findById.mockResolvedValue(DEV_T11);

    await expect(svc.syncFromDevice('7', TENANT_11)).resolves.toMatchObject({ success: true });
    expect(run).toHaveBeenCalledWith(DEV_T11);
  });

  it("scopes the returned recent events to the device's own tenant", async () => {
    const svc = new PunchesService(db, logger, kafka, { activeViolation: async () => null } as any);
    const feed = vi.spyOn(svc, 'getLiveFeed').mockResolvedValue([]);
    h.findById.mockResolvedValue(DEV_T11);
    // Force the "sync already in progress" short-circuit, which returns a feed.
    (svc as any).syncInProgress.add(DEV_T11.id);

    await svc.syncFromDevice('7', TENANT_11);
    expect(feed).toHaveBeenCalledWith(
      10,
      expect.objectContaining({ scope: 'TENANT', tenantId: 11, workspaceTenantId: null }),
    );
  });

  it('internal (no tenant) callers keep cross-tenant access for the poller', async () => {
    const svc = new PunchesService(db, logger, kafka, { activeViolation: async () => null } as any);
    const run = vi.spyOn(svc as any, 'runDeviceSync').mockResolvedValue(SYNC_OK);
    h.findById.mockResolvedValue(DEV_T12);

    await svc.syncFromDevice(8);
    expect(run).toHaveBeenCalledWith(DEV_T12);
  });
});

describe('syncAllPullDevices — tenant isolation', () => {
  it("only syncs (and reports) the caller tenant's terminals", async () => {
    const svc = new PunchesService(db, logger, kafka, { activeViolation: async () => null } as any);
    h.findAll.mockResolvedValue([DEV_T11, DEV_T12]);
    const one = vi.spyOn(svc, 'syncFromDevice').mockResolvedValue(SYNC_OK);

    const res = await svc.syncAllPullDevices(TENANT_11);

    expect(one).toHaveBeenCalledTimes(1);
    expect(one).toHaveBeenCalledWith(DEV_T11.id, TENANT_11);
    expect(res.deviceCount).toBe(1);
    expect(res.results.map((r) => r.deviceCode)).toEqual(['DEV-A']);
  });

  it("a tenant with no terminals gets an empty result, not other tenants'", async () => {
    const svc = new PunchesService(db, logger, kafka, { activeViolation: async () => null } as any);
    h.findAll.mockResolvedValue([DEV_T12]);
    const one = vi.spyOn(svc, 'syncFromDevice');

    const res = await svc.syncAllPullDevices(TENANT_11);
    expect(one).not.toHaveBeenCalled();
    expect(res.deviceCount).toBe(0);
    expect(res.results).toEqual([]);
  });
});
