/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';

/**
 * Suprema (G-SDK gateway) collection: live stream + periodic catch-up, both
 * idempotent; the bookmark never passes an unsaved punch; wall time follows the
 * terminal's own UTC offset; "Check now" uses the gateway (never ISAPI).
 */
const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  findById: vi.fn(),
  findMapping: vi.fn(),
  insertIdempotent: vi.fn(),
  outboxCreate: vi.fn(),
  publish: vi.fn(),
  fetchLogs: vi.fn(),
  getOffset: vi.fn(),
  isapi: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  DeviceRepository: class {
    findById = h.findById;
    findAll = vi.fn().mockResolvedValue([]);
    updateStatus = vi.fn();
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
vi.mock('@attendance/adapter-hikvision', () => ({
  ISAPIClient: class {
    constructor() {
      h.isapi();
    }
  },
}));
vi.mock('@attendance/adapter-suprema', () => ({
  SupremaDeviceAdapter: class {
    fetchLogs = h.fetchLogs;
    getTerminalUtcOffsetSeconds = h.getOffset;
    subscribe = vi.fn();
    close = vi.fn();
  },
}));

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
  id: 8,
  tenant_id: 3,
  organization_id: 5,
  device_code: 'DEV-SUP-01',
  vendor: 'SUPREMA',
  status: 'ONLINE',
  timezone: 'UTC',
  host: '192.168.1.3',
  port: 51211,
  branch_id: null,
  metadata: {},
};
const TENANT = { userId: 1, organizationId: 5, tenantId: 3, scope: 'TENANT' as const };
const OTHER_TENANT = { userId: 2, organizationId: 6, tenantId: 4, scope: 'TENANT' as const };

const event = (logId: number, deviceTime: string, source = 'REALTIME', user = '7') => ({
  vendorEventId: `540000001:${logId}`,
  vendorUserId: user,
  deviceTime,
  vendorPunchType: 'IN',
  vendorVerificationType: 'FACE',
  source,
  rawPayload: { ID: logId },
});

const routeDb = (opts: { existing?: boolean } = {}) =>
  h.dbQuery.mockImplementation((sql: string) => {
    if (/SELECT 1 FROM attendance_logs WHERE event_fingerprint/.test(sql))
      return Promise.resolve(opts.existing ? [{ 1: 1 }] : []);
    if (/INSERT INTO raw_punch_logs/.test(sql)) return Promise.resolve({ insertId: 11 });
    if (/MAX\(CAST\(SUBSTRING_INDEX/.test(sql)) return Promise.resolve([{ maxId: 4 }]);
    if (/FROM device_sync_checkpoints/.test(sql)) return Promise.resolve([]);
    return Promise.resolve([]);
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.findById.mockResolvedValue(DEVICE);
  h.findMapping.mockResolvedValue({ external_employee_id: 'E-7' });
  h.insertIdempotent.mockResolvedValue({ inserted: true, id: 1 });
  h.getOffset.mockResolvedValue(10800); // terminal reports GMT+3
  h.fetchLogs.mockResolvedValue({ events: [], nextCursor: { lastLogIndex: 5 }, hasMore: false });
  routeDb();
});

describe('Suprema punch timing', () => {
  it('uses the terminal’s own UTC offset for the wall time and measures the clock on live events', async () => {
    const s = svc();
    await s.runSupremaCatchup(DEVICE, 'connect'); // reads the offset from the terminal
    const instant = new Date(Date.now() - 3000);
    instant.setUTCMilliseconds(0);
    const outcome = await s.persistSupremaPunch(DEVICE, event(9, instant.toISOString()));

    expect(outcome).toBe('inserted');
    const row = h.insertIdempotent.mock.calls[0]![0];
    const wall = new Date(instant.getTime() + 10800_000).toISOString().slice(0, 19);
    expect(row.punchTime).toBe(wall.replace('T', ' '));
    expect(row.clockOffsetSeconds).toBeLessThanOrEqual(-2);
    expect(row.clockOffsetSeconds).toBeGreaterThanOrEqual(-5);
    const payload = h.outboxCreate.mock.calls[0]![0].payload;
    expect(payload.punchTime).toBe(`${wall}+03:00`);
    expect(payload.metadata.terminalUtcOffset).toBe('+03:00');
  });

  it('a catch-up (non-live) event gets no clock measurement', async () => {
    await svc().persistSupremaPunch(DEVICE, event(9, '2026-12-16T12:00:00.000Z', 'PULL'));
    expect(h.insertIdempotent.mock.calls[0]![0].clockOffsetSeconds).toBeUndefined();
  });
});

describe('Suprema dedupe + bookmark safety', () => {
  it('an already-stored punch writes no raw row and no outbox event', async () => {
    routeDb({ existing: true });
    const outcome = await svc().persistSupremaPunch(DEVICE, event(9, '2026-12-16T12:00:00Z'));
    expect(outcome).toBe('duplicate');
    expect(h.dbQuery.mock.calls.some(([sql]) => /INSERT INTO raw_punch_logs/.test(sql))).toBe(
      false,
    );
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });

  it('never moves the bookmark past a punch that failed to save; the next catch-up retries it', async () => {
    h.fetchLogs.mockResolvedValueOnce({
      events: [
        event(5, '2026-12-16T12:00:00Z', 'PULL', '7'),
        event(6, '2026-12-16T12:01:00Z', 'PULL', '8'),
      ],
      nextCursor: { lastLogIndex: 7 },
      hasMore: false,
    });
    h.insertIdempotent
      .mockResolvedValueOnce({ inserted: true })
      .mockRejectedValueOnce(new Error('db down'));
    const s = svc();

    const first = await s.runSupremaCatchup(DEVICE, 'interval');
    expect(first).toMatchObject({ ok: false, unreachable: false, inserted: 1 });
    expect(s.supremaCursor.get(DEVICE.id)).toBe(6);

    await s.runSupremaCatchup(DEVICE, 'interval');
    expect(h.fetchLogs.mock.calls[1]![1]).toEqual({ lastLogIndex: 6 });
  });

  it('a periodic catch-up that cannot read a "connected" terminal tears the stream down to redial', async () => {
    h.fetchLogs.mockRejectedValueOnce(new Error('UNAVAILABLE'));
    const s = svc();
    const unsubscribe = vi.fn();
    s.supremaSubscriptions.set(DEVICE.id, unsubscribe);
    s.supremaStreaming.set(DEVICE.id, Date.now());

    const r = await s.runSupremaCatchup(DEVICE, 'interval');
    expect(r).toMatchObject({ ok: false, unreachable: true });
    expect(s.supremaStreaming.has(DEVICE.id)).toBe(false);
    await new Promise((res) => setTimeout(res, 0));
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('catch-ups never overlap for the same terminal', async () => {
    let release!: () => void;
    h.fetchLogs.mockReturnValueOnce(
      new Promise((res) => {
        release = () => res({ events: [], nextCursor: { lastLogIndex: 5 }, hasMore: false });
      }),
    );
    const s = svc();
    const first = s.runSupremaCatchup(DEVICE, 'interval');
    await new Promise((res) => setTimeout(res, 0));
    expect(await s.runSupremaCatchup(DEVICE, 'manual')).toBeNull();
    release();
    await first;
  });
});

describe('Suprema "Check now"', () => {
  it('runs a gateway catch-up (never ISAPI) and reports what it found', async () => {
    h.fetchLogs.mockResolvedValueOnce({
      events: [event(5, '2026-12-16T12:00:00Z', 'PULL')],
      nextCursor: { lastLogIndex: 6 },
      hasMore: false,
    });
    const s = svc();
    vi.spyOn(s, 'getLiveFeed').mockResolvedValue([]);
    const r = await s.syncFromDevice(8, TENANT);
    expect(r).toMatchObject({ success: true, newCount: 1, duplicateCount: 0 });
    expect(h.isapi).not.toHaveBeenCalled();
  });

  it('an unreachable gateway is a clear 503, not a silent success', async () => {
    h.fetchLogs.mockRejectedValueOnce(new Error('UNAVAILABLE'));
    await expect(svc().syncFromDevice(8, TENANT)).rejects.toThrow(ServiceUnavailableException);
  });

  it('another tenant’s Suprema terminal is a 404 and is never read', async () => {
    await expect(svc().syncFromDevice(8, OTHER_TENANT)).rejects.toThrow(NotFoundException);
    expect(h.fetchLogs).not.toHaveBeenCalled();
  });
});

describe('Suprema collection status', () => {
  it('reports the live stream and the catch-up instead of push/pull', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (/GROUP BY source/.test(sql))
        return Promise.resolve([
          { source: 'REALTIME', n: 4 },
          { source: 'RECONCILIATION', n: 1 },
        ]);
      return Promise.resolve([]);
    });
    const s = svc();
    s.supremaSubscriptions.set(DEVICE.id, () => {});
    s.supremaStreaming.set(DEVICE.id, Date.now() - 60_000);
    s.supremaCatchupState.set(DEVICE.id, {
      lastRunAt: Date.now() - 30_000,
      result: { ok: true, unreachable: false, inserted: 2, duplicates: 0, message: null },
    });

    const st = await s.getCollectionStatus(8, TENANT);
    expect(st.stream).toMatchObject({ supported: true, state: 'CONNECTED' });
    expect(st.catchup).toMatchObject({
      supported: true,
      intervalSeconds: 120,
      ok: true,
      recovered: 2,
    });
    expect(st.catchup.nextRunAt).not.toBeNull();
    expect(st.last24h).toMatchObject({ stream: 4, pull: 1, push: 0 });
  });
});
