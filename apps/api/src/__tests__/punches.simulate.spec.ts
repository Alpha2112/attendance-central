/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tenant/workspace isolation for the /live "simulate punch" action. A simulated
 * punch must belong to the caller's workspace tenant/org — not a hardcoded org —
 * and must stamp tenant_id on the stored rows + the outbound event.
 */
const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  findByOrgAndCode: vi.fn(),
  listByOrg: vi.fn(),
  insertIdempotent: vi.fn(),
  publish: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  DeviceRepository: class {
    findByOrgAndCode = h.findByOrgAndCode;
    listByOrg = h.listByOrg;
    findById = vi.fn();
  },
  AttendanceLogRepository: class {
    insertIdempotent = h.insertIdempotent;
  },
  DeviceEmployeeMappingRepository: class {},
  OutboxRepository: class {},
  runInTransaction: async (_db: unknown, fn: (c: unknown) => unknown) => fn({}),
}));
vi.mock('@attendance/adapter-hikvision', () => ({ ISAPIClient: class {} }));
vi.mock('@attendance/adapter-suprema', () => ({ SupremaDeviceAdapter: class {} }));

const { PunchesService } = await import('../modules/punches/punches.service.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const db = { query: h.dbQuery } as any;
const kafka = { publish: h.publish } as any;
const svc = () => new PunchesService(db, logger, kafka);

const DEVICE_T11 = {
  id: 7, device_code: 'DEV-A', name: 'Dev A', vendor: 'HIKVISION', organization_id: 21, tenant_id: 11,
};
const DEVICE_ORG1 = {
  id: 1, device_code: 'DEV-HQ-HIK01', name: 'HQ', vendor: 'HIKVISION', organization_id: 1, tenant_id: 3,
};

// A tenant admin (or a platform admin confined to the tenant-11 workspace).
const TENANT = { userId: 9, scope: 'TENANT', tenantId: 11, organizationId: 21 } as any;
// An unconfined platform caller (localhost / global console).
const PLATFORM = { userId: 1, scope: 'PLATFORM', tenantId: 3, organizationId: 1 } as any;

beforeEach(() => {
  vi.clearAllMocks();
  h.dbQuery.mockImplementation((sql: string) => {
    if (/FROM organizations WHERE id/i.test(sql)) return Promise.resolve([{ code: 'ORG-ALPHA' }]);
    if (/INSERT INTO raw_punch_logs/i.test(sql)) return Promise.resolve({ insertId: 5 });
    return Promise.resolve([]);
  });
  h.insertIdempotent.mockResolvedValue({ id: 9 });
  h.publish.mockResolvedValue(undefined);
});

describe('ingestSimulatedPunch — tenant/workspace isolation', () => {
  it('stamps the caller workspace tenant + org (not a hardcoded org)', async () => {
    h.findByOrgAndCode.mockResolvedValue(DEVICE_T11);
    await svc().ingestSimulatedPunch({ employeeId: 'EMP-1001' } as any, TENANT);

    // Org resolved from the workspace, not hardcoded 1.
    expect(h.findByOrgAndCode).toHaveBeenCalledWith(21, expect.any(String));

    // attendance_logs row carries the device's tenant.
    expect(h.insertIdempotent).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 11, organizationId: 21 }),
    );

    // raw_punch_logs insert stamps tenant_id (2nd param after event_date).
    const rawCall = h.dbQuery.mock.calls.find((c) => /INSERT INTO raw_punch_logs/i.test(String(c[0])));
    expect(rawCall).toBeTruthy();
    expect(rawCall![1][1]).toBe(11);

    // Outbound normalized event carries the real org code, not ORG-TECHIVE.
    const payload = h.publish.mock.calls[0]?.[0]?.value;
    expect(payload.organizationId).toBe('ORG-ALPHA');
  });

  it('an unconfined platform caller keeps the legacy default org (1)', async () => {
    h.findByOrgAndCode.mockResolvedValue(DEVICE_ORG1);
    await svc().ingestSimulatedPunch({ employeeId: 'EMP-1001' } as any, PLATFORM);
    expect(h.findByOrgAndCode).toHaveBeenCalledWith(1, expect.any(String));
    expect(h.insertIdempotent).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 3, organizationId: 1 }),
    );
  });

  it('refuses to simulate when the workspace has no device', async () => {
    h.findByOrgAndCode.mockResolvedValue(null);
    h.listByOrg.mockResolvedValue([]);
    await expect(svc().ingestSimulatedPunch({} as any, TENANT)).rejects.toThrow(/No active terminal/i);
  });
});

describe('purgeLogs — tenant-scoped (no cross-tenant wipe)', () => {
  it('a tenant purges ONLY its own punch logs', async () => {
    h.findByOrgAndCode.mockResolvedValue(null);
    await svc().purgeLogs(TENANT);
    const deletes = h.dbQuery.mock.calls.filter((c) => /DELETE FROM attendance_logs/i.test(String(c[0])));
    expect(deletes.length).toBe(1);
    expect(String(deletes[0]![0])).toMatch(/WHERE tenant_id = \?/);
    expect(deletes[0]![1]).toEqual([11]);
  });

  it('an unconfined platform admin may purge everything', async () => {
    h.findByOrgAndCode.mockResolvedValue(null);
    await svc().purgeLogs(PLATFORM);
    const del = h.dbQuery.mock.calls.find((c) => /DELETE FROM attendance_logs/i.test(String(c[0])));
    expect(String(del![0])).not.toMatch(/WHERE/);
  });
});
