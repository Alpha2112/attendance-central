/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

/**
 * Anviz collection (TC_B pull): each pass reads the terminal's NEW records and
 * stores them through the shared idempotent save path; the adapter marks them
 * collected on the terminal only after the store callback resolves. A failed
 * save aborts the pass so nothing is marked and the records are read again.
 * The adapter itself (wire protocol, clear-after-store) is covered by
 * packages/adapter-anviz; here it is a stub that mimics that contract.
 */
const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  findById: vi.fn(),
  updateStatus: vi.fn(),
  findMapping: vi.fn(),
  insertIdempotent: vi.fn(),
  outboxCreate: vi.fn(),
  publish: vi.fn(),
  collectNew: vi.fn(),
  cleared: [] as number[],
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  DeviceRepository: class {
    findById = h.findById;
    findAll = vi.fn().mockResolvedValue([]);
    updateStatus = h.updateStatus;
  },
  AttendanceLogRepository: class {
    insertIdempotent = h.insertIdempotent;
  },
  DeviceEmployeeMappingRepository: class {
    findMapping = h.findMapping;
  },
  OutboxRepository: class {
    create = h.outboxCreate;
  },
  runInTransaction: async (_db: unknown, fn: (c: unknown) => unknown) => fn({}),
}));
vi.mock('@attendance/adapter-hikvision', () => ({ ISAPIClient: class {} }));
vi.mock('@attendance/adapter-suprema', () => ({
  SupremaDeviceAdapter: class {
    subscribe = vi.fn();
    close = vi.fn();
  },
}));
vi.mock('@attendance/adapter-anviz', () => {
  class AnvizStoreError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'AnvizStoreError';
    }
  }
  return {
    AnvizStoreError,
    AnvizDeviceAdapter: class {
      collectNew = h.collectNew;
    },
  };
});

const { PunchesService } = await import('../modules/punches/punches.service.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const svc = (): any =>
  new PunchesService(
    { query: h.dbQuery } as any,
    logger,
    { publish: h.publish } as any,
    { activeViolation: async () => null } as any,
  );

const DEVICE = {
  id: 40,
  tenant_id: 3,
  organization_id: 5,
  device_code: 'DEV-ANVIZ-01',
  serial_number: null,
  vendor: 'ANVIZ',
  host: '192.168.1.50',
  port: 5010,
  status: 'ONLINE',
  timezone: 'Africa/Addis_Ababa', // UTC+3, no DST
  push_token_hash: null,
  created_at: new Date('2026-12-16T00:00:00Z'),
  branch_id: null,
  metadata: {},
};
const TENANT = { userId: 1, organizationId: 5, tenantId: 3, scope: 'TENANT' as const };
const OTHER_TENANT = { userId: 2, organizationId: 6, tenantId: 4, scope: 'TENANT' as const };

/** An event the way AnvizDeviceAdapter.toRawEvent builds it. */
const ev = (userId: string, iso: string) => ({
  deviceId: DEVICE.device_code,
  vendorUserId: userId,
  vendorEventId: `${userId}:1`,
  deviceTime: new Date(iso).toISOString(),
  vendorPunchType: 'IN',
  vendorVerificationType: 'FINGERPRINT',
  source: 'PULL',
  rawPayload: { userId, time: iso },
});

/** The adapter contract: store first, clear exactly N only if store resolved. */
const terminalWith = (events: any[], terminalWall: string | null = null) =>
  h.collectNew.mockImplementation(async (_dev: unknown, store: any) => {
    if (events.length === 0) return { read: 0, cleared: 0, terminalWall };
    await store(events, events, { terminalWall, readAt: new Date('2026-12-17T05:01:00Z') });
    h.cleared.push(events.length);
    return { read: events.length, cleared: events.length, terminalWall };
  });

const routeDb = (opts: { existing?: boolean } = {}) =>
  h.dbQuery.mockImplementation((sql: string) => {
    if (/SELECT 1 FROM attendance_logs WHERE event_fingerprint/.test(sql))
      return Promise.resolve(opts.existing ? [{ 1: 1 }] : []);
    if (/INSERT INTO raw_punch_logs/.test(sql)) return Promise.resolve({ insertId: 11 });
    return Promise.resolve([]);
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.cleared.length = 0;
  h.findById.mockResolvedValue({ ...DEVICE });
  h.findMapping.mockResolvedValue({ external_employee_id: 'EMP-001' });
  h.insertIdempotent.mockResolvedValue({ inserted: true, id: 1 });
  h.updateStatus.mockResolvedValue(undefined);
  routeDb();
  terminalWith([]);
});

describe('Anviz collection pass', () => {
  it('stores each new record, then lets the adapter clear them', async () => {
    terminalWith(
      [ev('7', '2026-12-17T08:01:00+03:00'), ev('8', '2026-12-17T08:02:00+03:00')],
      '2026-12-17 08:01:30', // terminal clock 30 s ahead of readAt (05:01:00Z)
    );
    const r = await svc().runAnvizCollection({ ...DEVICE }, 'interval');
    expect(r).toMatchObject({ ok: true, read: 2, inserted: 2, duplicates: 0 });
    expect(h.cleared).toEqual([2]);
    expect(h.insertIdempotent).toHaveBeenCalledTimes(2);
    const first = h.insertIdempotent.mock.calls[0]![0];
    expect(first.punchTimeUtc.toISOString()).toBe('2026-12-17T05:01:00.000Z');
    expect(first).toMatchObject({ source: 'PULL', employeeId: 'EMP-001', clockOffsetSeconds: 30 });
    expect(h.outboxCreate).toHaveBeenCalledTimes(2);
  });

  it('a re-read record is a duplicate, not a second punch', async () => {
    routeDb({ existing: true });
    terminalWith([ev('7', '2026-12-17T08:01:00+03:00')]);
    const r = await svc().runAnvizCollection({ ...DEVICE }, 'interval');
    expect(r).toMatchObject({ ok: true, inserted: 0, duplicates: 1 });
    expect(h.insertIdempotent).not.toHaveBeenCalled();
    expect(h.outboxCreate).not.toHaveBeenCalled();
  });

  it('a failed save clears nothing and does not mark the terminal offline', async () => {
    h.insertIdempotent.mockRejectedValue(new Error('db down'));
    terminalWith([ev('7', '2026-12-17T08:01:00+03:00')]);
    const r = await svc().runAnvizCollection({ ...DEVICE }, 'interval');
    expect(r).toMatchObject({ ok: false, unreachable: false });
    expect(r.message).toMatch(/read again on the next check/);
    expect(h.cleared).toEqual([]);
    expect(h.updateStatus).not.toHaveBeenCalledWith(DEVICE.id, 'OFFLINE', expect.anything());
  });

  it('history from before registration is skipped (Manual Sync brings it in)', async () => {
    terminalWith([ev('7', '2026-12-10T08:00:00+03:00')]);
    const r = await svc().runAnvizCollection({ ...DEVICE }, 'interval');
    expect(r).toMatchObject({ ok: true, read: 1, inserted: 0 });
    expect(h.insertIdempotent).not.toHaveBeenCalled();
    expect(h.cleared).toEqual([1]);
  });

  it('an unreachable terminal is marked OFFLINE, and back ONLINE when it answers', async () => {
    h.collectNew.mockRejectedValue(
      new Error('The terminal at 192.168.1.50:5010 could not be reached.'),
    );
    const s = svc();
    const dev = { ...DEVICE };
    const r = await s.runAnvizCollection(dev, 'interval');
    expect(r).toMatchObject({ ok: false, unreachable: true });
    expect(h.updateStatus).toHaveBeenLastCalledWith(DEVICE.id, 'OFFLINE', expect.any(Date));
    terminalWith([]);
    await s.runAnvizCollection(dev, 'interval');
    expect(h.updateStatus).toHaveBeenLastCalledWith(DEVICE.id, 'ONLINE', expect.any(Date));
  });

  it('never runs two passes on one terminal at once', async () => {
    let release!: () => void;
    h.collectNew.mockImplementation(
      () =>
        new Promise((res) => (release = () => res({ read: 0, cleared: 0, terminalWall: null }))),
    );
    const s = svc();
    const first = s.runAnvizCollection({ ...DEVICE }, 'interval');
    expect(await s.runAnvizCollection({ ...DEVICE }, 'manual')).toBeNull();
    release();
    expect(await first).toMatchObject({ ok: true });
  });
});

describe('Anviz Check now + status', () => {
  it('Check now runs a pass and reports the counts', async () => {
    terminalWith([ev('7', '2026-12-17T08:01:00+03:00')]);
    const res = await svc().syncFromDevice(DEVICE.id, TENANT);
    expect(res).toMatchObject({ success: true, syncedCount: 1, newCount: 1, duplicateCount: 0 });
  });

  it('Check now is a 503 with the reason when the terminal does not answer', async () => {
    h.collectNew.mockRejectedValue(new Error('The terminal could not be reached.'));
    await expect(svc().syncFromDevice(DEVICE.id, TENANT)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('Check now asks to start a stopped terminal first', async () => {
    h.findById.mockResolvedValue({ ...DEVICE, status: 'MAINTENANCE' });
    await expect(svc().syncFromDevice(DEVICE.id, TENANT)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(h.collectNew).not.toHaveBeenCalled();
  });

  it('another workspace gets a 404', async () => {
    await expect(svc().syncFromDevice(DEVICE.id, OTHER_TENANT)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(h.collectNew).not.toHaveBeenCalled();
  });

  it('the collection status shows live pull collection', async () => {
    const st = await svc().getCollectionStatus(DEVICE.id, TENANT);
    expect(st.push).toMatchObject({ kind: 'NONE', collectionSupported: true });
    expect(st.pull).toMatchObject({ supported: true, mode: 'LIVE', intervalSeconds: 5 });
  });

  it('the status carries the last failure reason', async () => {
    h.collectNew.mockRejectedValue(new Error('The terminal could not be reached.'));
    const s = svc();
    await s.runAnvizCollection({ ...DEVICE }, 'interval');
    const st = await s.getCollectionStatus(DEVICE.id, TENANT);
    expect(st.pull).toMatchObject({ ok: false, message: 'The terminal could not be reached.' });
  });
});
