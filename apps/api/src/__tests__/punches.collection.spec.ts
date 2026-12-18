/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';

/**
 * Punch collection cadence: push + pull run together without duplicates, and
 * while push is healthy the background pull is only a slow backup.
 */
const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  findMapping: vi.fn(),
  insertIdempotent: vi.fn(),
  outboxCreate: vi.fn(),
  publish: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  DeviceRepository: class {
    findByOrgAndCode = vi.fn();
    listByOrg = vi.fn();
    findById = vi.fn();
    findAll = vi.fn();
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
vi.mock('@attendance/adapter-suprema', () => ({ SupremaDeviceAdapter: class {} }));

const { PunchesService } = await import('../modules/punches/punches.service.js');
const cadence = await import('../modules/punches/collection-cadence.js');
const { generatePushToken } = await import('../modules/devices/device-push-token.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const db = { query: h.dbQuery } as any;
const svc = () =>
  new PunchesService(
    db,
    logger,
    { publish: h.publish } as any,
    {
      activeViolation: async () => null,
    } as any,
  );

const { token, hash } = generatePushToken();
const DEVICE = {
  id: 40,
  tenant_id: 11,
  organization_id: 21,
  device_code: 'DEV-HQ-HIK01',
  vendor: 'HIKVISION',
  status: 'ONLINE',
  branch_id: null,
  push_token_hash: hash,
};
const HEARTBEAT = {
  ipAddress: '192.168.1.2',
  eventType: 'heartBeat',
  dateTime: '2026-12-16T15:00:00+03:00',
};
const PULL_EVENT = {
  major: 5,
  minor: 75,
  time: '2026-12-16T14:24:27+02:00',
  employeeNoString: '2',
  serialNo: 2295,
};

const routeDb = (opts: { existingFingerprint?: boolean } = {}) =>
  h.dbQuery.mockImplementation((sql: string, params: unknown[]) => {
    if (/WHERE push_token_hash = \?/.test(sql))
      return Promise.resolve(params[0] === hash ? [DEVICE] : []);
    if (/SELECT 1 FROM attendance_logs WHERE event_fingerprint/.test(sql))
      return Promise.resolve(opts.existingFingerprint ? [{ 1: 1 }] : []);
    if (/INSERT INTO raw_punch_logs/.test(sql)) return Promise.resolve({ insertId: 7 });
    if (/clock_offset_seconds IS NOT NULL/.test(sql))
      return Promise.resolve([
        {
          off: -3615,
          at: '2026-12-16T16:06:19.618000Z',
          terminal_time: '2026-12-16T18:06:04+03:00',
        },
        { off: -3601, at: '2026-12-16T15:55:48.000000Z', terminal_time: null },
      ]);
    if (/GROUP BY source/.test(sql))
      return Promise.resolve([
        { source: 'PUSH', n: 3 },
        { source: 'PULL', n: '1' },
      ]);
    if (/ORDER BY id DESC LIMIT 1/.test(sql))
      return Promise.resolve([
        {
          source: 'PUSH',
          punch_time_utc: new Date('2026-12-16T12:24:27Z'),
          stored_at: '2026-12-16T12:24:45.160110Z',
        },
      ]);
    return Promise.resolve([]);
  });

const CFG = { backupPullIntervalMs: 120_000, pushActiveWindowMs: 900_000 };

beforeEach(() => {
  vi.clearAllMocks();
  h.findMapping.mockResolvedValue(null);
  h.insertIdempotent.mockResolvedValue({ inserted: true, id: 1 });
});
afterEach(() => vi.useRealTimers());

describe('collection cadence (pure)', () => {
  it('pulls every tick (LIVE) when the terminal has never pushed', () => {
    expect(cadence.pullModeFor(1_000, undefined, CFG)).toBe('LIVE');
    expect(cadence.shouldPullNow(1_000, undefined, 999, CFG)).toBe(true);
  });

  it('drops to the BACKUP cadence while push is active', () => {
    const now = 10_000_000;
    const pushedAt = now - 30_000;
    expect(cadence.pullModeFor(now, pushedAt, CFG)).toBe('BACKUP');
    expect(cadence.shouldPullNow(now, pushedAt, now - 60_000, CFG)).toBe(false);
    expect(cadence.shouldPullNow(now, pushedAt, now - 120_000, CFG)).toBe(true);
    expect(cadence.shouldPullNow(now, pushedAt, undefined, CFG)).toBe(true);
  });

  it('returns to LIVE when push goes quiet past the window (safe default)', () => {
    const now = 10_000_000;
    expect(cadence.pullModeFor(now, now - 900_001, CFG)).toBe('LIVE');
    expect(cadence.shouldPullNow(now, now - 900_001, now - 1_000, CFG)).toBe(true);
  });

  it('treats a push timestamp in the future (clock jump) as inactive', () => {
    expect(cadence.pullModeFor(1_000, 5_000, CFG)).toBe('LIVE');
  });

  it('reads env with defaults, bounds and a window of at least two backup cycles', () => {
    expect(cadence.readCollectionCadenceConfig({})).toEqual({
      backupPullIntervalMs: 120_000,
      pushActiveWindowMs: 900_000,
    });
    // Too small / garbage values never turn the backup into a hammer.
    expect(
      cadence.readCollectionCadenceConfig({ HIKVISION_BACKUP_PULL_INTERVAL_MS: '5' })
        .backupPullIntervalMs,
    ).toBe(10_000);
    expect(
      cadence.readCollectionCadenceConfig({ HIKVISION_BACKUP_PULL_INTERVAL_MS: 'abc' })
        .backupPullIntervalMs,
    ).toBe(120_000);
    expect(
      cadence.readCollectionCadenceConfig({
        HIKVISION_BACKUP_PULL_INTERVAL_MS: '600000',
        HIKVISION_PUSH_ACTIVE_WINDOW_MS: '60000',
      }).pushActiveWindowMs,
    ).toBe(1_200_000);
  });
});

describe('background poller honours push health', () => {
  const tick = (s: any) => s.runPollTick();
  const setup = () => {
    routeDb();
    const s: any = svc();
    s.deviceRepo.findAll.mockResolvedValue([DEVICE]);
    s.syncFromDevice = vi.fn().mockResolvedValue({});
    return s;
  };

  it('pulls every tick while the terminal does not push', async () => {
    const s = setup();
    await tick(s);
    await tick(s);
    expect(s.syncFromDevice).toHaveBeenCalledTimes(2);
  });

  it('after a push (even a heartbeat), pulls only on the backup cadence', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));
    const s = setup();
    expect(await s.handleHikvisionPushForToken(token, HEARTBEAT)).toEqual(
      expect.objectContaining({ count: 0 }),
    );
    await tick(s); // first backup pull
    vi.setSystemTime(new Date('2026-12-16T12:01:00Z'));
    await tick(s); // 60s later: skipped
    expect(s.syncFromDevice).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date('2026-12-16T12:02:01Z'));
    await s.handleHikvisionPushForToken(token, HEARTBEAT);
    await tick(s); // 2 min later: backup pull
    expect(s.syncFromDevice).toHaveBeenCalledTimes(2);
  });

  it('a failing terminal never stops the tick for the others, and ticks never overlap', async () => {
    const s = setup();
    const other = { ...DEVICE, id: 41 };
    s.deviceRepo.findAll.mockResolvedValue([DEVICE, other]);
    s.syncFromDevice = vi.fn((id: number) =>
      id === 40 ? Promise.reject(new Error('unreachable')) : Promise.resolve({}),
    );
    await Promise.all([tick(s), tick(s)]);
    expect(s.syncFromDevice.mock.calls.map((c: unknown[]) => c[0])).toEqual([40, 41]);
  });
});

describe('one punch → one raw row', () => {
  it('skips the raw row when the punch is already stored (push got it first)', async () => {
    routeDb({ existingFingerprint: true });
    const r = await (svc() as any).ingestHikvisionEvent(DEVICE, PULL_EVENT, 'PULL');
    expect(r).toEqual({ processed: true, inserted: false });
    expect(h.dbQuery.mock.calls.some((c) => /INSERT INTO raw_punch_logs/.test(String(c[0])))).toBe(
      false,
    );
    expect(h.insertIdempotent).not.toHaveBeenCalled();
    expect(h.outboxCreate).not.toHaveBeenCalled();
  });

  it('a new punch still writes raw + attendance + outbox', async () => {
    routeDb();
    const r = await (svc() as any).ingestHikvisionEvent(DEVICE, PULL_EVENT, 'PULL');
    expect(r).toEqual({ processed: true, inserted: true });
    expect(h.dbQuery.mock.calls.some((c) => /INSERT INTO raw_punch_logs/.test(String(c[0])))).toBe(
      true,
    );
    expect(h.outboxCreate).toHaveBeenCalledTimes(1);
  });
});

describe('clock offset is measured on live push only', () => {
  it('push stores terminal-time − receive-time; pull stores nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T16:06:19Z'));
    routeDb();
    const s: any = svc();
    const live = { ...PULL_EVENT, time: '2026-12-16T18:06:04+03:00', serialNo: 2311 };
    await s.ingestHikvisionEvent(DEVICE, live, 'PUSH');
    expect(h.insertIdempotent.mock.calls[0]![0].clockOffsetSeconds).toBe(-3615);
    await s.ingestHikvisionEvent(DEVICE, { ...live, serialNo: 2312 }, 'PULL');
    expect(h.insertIdempotent.mock.calls[1]![0].clockOffsetSeconds).toBeUndefined();
  });
});

describe('getCollectionStatus', () => {
  const tenant = (tenantId: number) =>
    ({ tenantId, scope: 'TENANT', all: false, organizationId: 21 }) as any;

  it("reports push, pull cadence and last-24h sources for the tenant's own terminal", async () => {
    routeDb();
    const s: any = svc();
    s.deviceRepo.findById.mockResolvedValue(DEVICE);
    await s.handleHikvisionPushForToken(token, HEARTBEAT);
    const st = await s.getCollectionStatus(40, tenant(11));
    expect(st.push).toEqual(
      expect.objectContaining({ urlConfigured: true, active: true, activeWindowSeconds: 900 }),
    );
    expect(st.pull).toEqual(
      expect.objectContaining({
        supported: true,
        running: true,
        mode: 'BACKUP',
        intervalSeconds: 120,
      }),
    );
    expect(st.last24h).toEqual({ push: 3, pull: 1, stream: 0, other: 0 });
    expect(st.stream).toMatchObject({ supported: false, state: 'NOT_USED' });
    expect(st.clock).toEqual({
      status: 'WRONG',
      offsetSeconds: -3601,
      measuredAt: '2026-12-16T16:06:19.618Z',
      terminalUtcOffset: '+03:00',
      samples: 2,
    });
    expect(st.lastPunch).toEqual({
      source: 'PUSH',
      punchTimeUtc: '2026-12-16T12:24:27.000Z',
      storedAt: '2026-12-16T12:24:45.160Z',
    });
    // The push token hash is never part of the response.
    expect(JSON.stringify(st)).not.toContain(hash);
  });

  it('reports LIVE pull when the terminal has not pushed', async () => {
    routeDb();
    const s: any = svc();
    s.deviceRepo.findById.mockResolvedValue({ ...DEVICE, push_token_hash: null });
    const st = await s.getCollectionStatus(40, tenant(11));
    expect(st.push.urlConfigured).toBe(false);
    expect(st.pull.mode).toBe('LIVE');
    expect(st.pull.intervalSeconds).toBe(1);
  });

  it("another tenant's terminal is a 404, indistinguishable from a missing one", async () => {
    routeDb();
    const s: any = svc();
    s.deviceRepo.findById.mockResolvedValue(DEVICE);
    await expect(s.getCollectionStatus(40, tenant(99))).rejects.toBeInstanceOf(NotFoundException);
    s.deviceRepo.findById.mockResolvedValue(null);
    await expect(s.getCollectionStatus(40, tenant(11))).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('Suprema catch-up cadence config', () => {
  it('defaults to 2 minutes and is bounded', () => {
    expect(cadence.readSupremaCatchupIntervalMs({})).toBe(120_000);
    expect(cadence.readSupremaCatchupIntervalMs({ SUPREMA_CATCHUP_INTERVAL_MS: '5' })).toBe(10_000);
    expect(cadence.readSupremaCatchupIntervalMs({ SUPREMA_CATCHUP_INTERVAL_MS: 'x' })).toBe(
      120_000,
    );
    expect(cadence.isCatchupDue(1000, undefined, 120_000)).toBe(true);
    expect(cadence.isCatchupDue(100_000, 0, 120_000)).toBe(false);
    expect(cadence.isCatchupDue(120_000, 0, 120_000)).toBe(true);
  });
});
