/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Automatic collection starts when the terminal was registered: Hikvision pull
 * and Suprema catch-up never import (and never send to HR) the terminal's older
 * history — that is Manual Sync's job. Live events are never filtered.
 */
const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  findMapping: vi.fn(),
  insertIdempotent: vi.fn(),
  outboxCreate: vi.fn(),
  publish: vi.fn(),
  search: vi.fn(),
  fetchLogs: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  DeviceRepository: class {
    findById = vi.fn();
    findAll = vi.fn().mockResolvedValue([]);
    updateStatus = vi.fn();
    update = vi.fn();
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
    searchAcsEvents = h.search;
  },
}));
vi.mock('@attendance/adapter-suprema', () => ({
  SupremaDeviceAdapter: class {
    fetchLogs = h.fetchLogs;
    getTerminalUtcOffsetSeconds = vi.fn().mockResolvedValue(10800);
    subscribe = vi.fn();
    close = vi.fn();
  },
}));

const { PunchesService } = await import('../modules/punches/punches.service.js');
const { isBeforeCollectionStart, COLLECTION_START_GRACE_MS } =
  await import('../modules/punches/collection-start.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const svc = (): any =>
  new PunchesService(
    { query: h.dbQuery } as any,
    logger,
    { publish: h.publish } as any,
    { activeViolation: async () => null } as any,
  );

const REGISTERED = new Date('2026-12-16T18:13:00Z');
const OLD = '2026-08-03T15:14:02+03:00'; // months before registration
const NEW = '2026-12-16T21:14:16+03:00'; // after registration (18:14:16Z)

beforeEach(() => {
  vi.clearAllMocks();
  h.findMapping.mockResolvedValue(null);
  h.insertIdempotent.mockResolvedValue({ inserted: true });
  h.dbQuery.mockImplementation((sql: string) => {
    if (/INSERT INTO raw_punch_logs/.test(sql)) return Promise.resolve({ insertId: 3 });
    return Promise.resolve([]);
  });
});

describe('isBeforeCollectionStart', () => {
  it('compares against registration time minus a small grace', () => {
    expect(isBeforeCollectionStart(REGISTERED, new Date(OLD))).toBe(true);
    expect(isBeforeCollectionStart(REGISTERED, new Date(NEW))).toBe(false);
    const withinGrace = new Date(REGISTERED.getTime() - COLLECTION_START_GRACE_MS + 1000);
    expect(isBeforeCollectionStart(REGISTERED, withinGrace)).toBe(false);
    expect(isBeforeCollectionStart(null, new Date(OLD))).toBe(false); // unknown -> never filter
  });
});

describe('Hikvision pull', () => {
  const HIK = {
    id: 55,
    tenant_id: 11,
    organization_id: 21,
    device_code: 'DEV-HQ-HIK01',
    vendor: 'HIKVISION',
    status: 'ONLINE',
    host: '192.168.1.2',
    port: 80,
    timezone: 'UTC',
    branch_id: null,
    metadata: { username: 'admin', password: 'x' },
    created_at: REGISTERED,
  };

  it('stores punches since registration and stops paging at older history', async () => {
    h.search
      .mockResolvedValueOnce({ AcsEvent: { totalMatches: 90 } }) // count
      .mockResolvedValueOnce({
        AcsEvent: {
          InfoList: [
            { serialNo: 89, time: OLD, employeeNoString: '11', minor: 75 },
            { serialNo: 90, time: NEW, employeeNoString: '1', minor: 75 },
          ],
        },
      });
    const s = svc();
    vi.spyOn(s, 'getLiveFeed').mockResolvedValue([]);
    const r = await s.runDeviceSync(HIK);

    expect(r.newCount).toBe(1);
    expect(h.insertIdempotent).toHaveBeenCalledTimes(1);
    expect(h.search).toHaveBeenCalledTimes(2); // never walked back into the history
  });

  it('identifies a person by employee number or card only, never by display name', async () => {
    const s = svc();
    // No employee number and no card: not a punch, whatever the name says.
    expect(await s.ingestHikvisionEvent(HIK, { time: NEW, name: 'amare', minor: 75 })).toEqual({
      processed: false,
      inserted: false,
    });
    // Card only: the card number is the identity.
    await s.ingestHikvisionEvent(HIK, { time: NEW, name: 'amare', cardNo: '7788', minor: 75 });
    expect(h.findMapping).toHaveBeenLastCalledWith(55, '7788');
  });
});

describe('Suprema catch-up', () => {
  const SUP = {
    id: 56,
    tenant_id: 11,
    organization_id: 21,
    device_code: 'sup98',
    vendor: 'SUPREMA',
    status: 'ONLINE',
    host: '192.168.1.3',
    port: 51211,
    timezone: 'UTC',
    branch_id: null,
    metadata: {},
    created_at: REGISTERED,
  };
  const ev = (logId: number, t: string, source: string) => ({
    vendorEventId: `538203201:${logId}`,
    vendorUserId: '11',
    deviceTime: new Date(t).toISOString(),
    vendorPunchType: 'IN',
    vendorVerificationType: 'FACE',
    source,
  });

  it('skips history from before registration without writing anything, but keeps new punches', async () => {
    h.fetchLogs.mockResolvedValueOnce({
      events: [ev(10337, OLD, 'PULL'), ev(13600, NEW, 'PULL')],
      nextCursor: { lastLogIndex: 13601 },
      hasMore: false,
    });
    const s = svc();
    const r = await s.runSupremaCatchup(SUP, 'connect');

    expect(r).toMatchObject({ ok: true, inserted: 1 });
    expect(h.insertIdempotent).toHaveBeenCalledTimes(1);
    const rawInserts = h.dbQuery.mock.calls.filter(([sql]) =>
      /INSERT INTO raw_punch_logs/.test(sql),
    );
    expect(rawInserts).toHaveLength(1);
    // The read position is saved, so a restart doesn't re-scan the history.
    const checkpoint = h.dbQuery.mock.calls.find(([sql]) =>
      /INSERT INTO device_sync_checkpoints/.test(sql),
    );
    expect(checkpoint?.[1]).toEqual([56, 13600]);
  });

  it('a live stream event is always stored, even if the terminal clock says it is old', async () => {
    const outcome = await svc().persistSupremaPunch(SUP, ev(13601, OLD, 'REALTIME'));
    expect(outcome).toBe('inserted');
  });
});
