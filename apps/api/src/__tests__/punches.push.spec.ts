/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException, GoneException } from '@nestjs/common';

/**
 * PUBLIC Hikvision push receiver. Each terminal pushes to its own tokenized URL:
 * the token decides the tenant/organization (never a hardcoded org), unknown
 * tokens store nothing, and untrusted bodies never crash the handler (SEC-8).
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
const { generatePushToken, hashPushToken, isPushTokenShaped } =
  await import('../modules/devices/device-push-token.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const db = { query: h.dbQuery } as any;
const kafka = { publish: h.publish } as any;
const svc = () =>
  new PunchesService(db, logger, kafka, { activeViolation: async () => null } as any);

const { token, hash } = generatePushToken();
const DEVICE_T11 = {
  id: 40,
  tenant_id: 11,
  organization_id: 21,
  device_code: 'DEV-HQ-HIK01',
  vendor: 'HIKVISION',
  status: 'ONLINE',
  branch_id: null,
};
// What a terminal actually pushes (JSON / multipart event_log part).
const EVENT = {
  ipAddress: '192.168.100.230',
  dateTime: '2026-12-09T08:00:00+03:00',
  eventType: 'AccessControllerEvent',
  AccessControllerEvent: {
    majorEventType: 5,
    subEventType: 76,
    employeeNoString: '7',
    serialNo: 99,
    currentVerifyMode: 'cardOrFace',
  },
};

const mockDevice = (device: any, bookmark: { rawMax?: number; checkpoint?: number } = {}) =>
  h.dbQuery.mockImplementation((sql: string, params: unknown[]) => {
    if (/MAX\(CAST\(vendor_event_id/.test(sql))
      return Promise.resolve([{ maxSerial: bookmark.rawMax ?? null }]);
    if (/FROM device_sync_checkpoints/.test(sql))
      return Promise.resolve(bookmark.checkpoint != null ? [{ v: bookmark.checkpoint }] : []);
    if (/WHERE push_token_hash = \?/.test(sql))
      return Promise.resolve(device && params[0] === hash ? [device] : []);
    if (/FROM organizations WHERE id/.test(sql)) return Promise.resolve([{ code: 'ORG-ALPHA' }]);
    if (/INSERT INTO raw_punch_logs/.test(sql)) return Promise.resolve({ insertId: 5 });
    return Promise.resolve([]);
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.findMapping.mockResolvedValue(null);
  h.insertIdempotent.mockResolvedValue({ inserted: true, id: 1 });
});

describe('push tokens', () => {
  it('are 256-bit URL-safe and only their SHA-256 is stored', () => {
    expect(isPushTokenShaped(token)).toBe(true);
    expect(hash).toBe(hashPushToken(token));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(generatePushToken().token).not.toBe(token);
  });
});

describe('tokenized push receiver', () => {
  it("stamps the event with the TOKEN's terminal tenant + organization", async () => {
    mockDevice(DEVICE_T11);
    expect(await svc().handleHikvisionPushForToken(token, EVENT)).toEqual({
      received: true,
      count: 1,
    });
    const raw = h.dbQuery.mock.calls.find((c) => /INSERT INTO raw_punch_logs/.test(String(c[0])))!;
    expect(raw[1][1]).toBe(11); // tenant_id
    expect(raw[1][2]).toBe(21); // organization_id
    expect(raw[1][5]).toBe('99'); // vendor_event_id = terminal serial (feeds the sync floor)
    expect(h.insertIdempotent).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 11, organizationId: 21, deviceId: 40, source: 'PUSH' }),
      expect.anything(),
    );
    expect(h.outboxCreate.mock.calls[0]![0].organizationId).toBe(21);
  });

  it("reads the terminal's real fields: dateTime + subEventType (76 = OUT)", async () => {
    mockDevice(DEVICE_T11);
    await svc().handleHikvisionPushForToken(token, EVENT);
    const row = h.insertIdempotent.mock.calls[0]![0];
    expect(row.punchType).toBe('OUT');
    expect(new Date(row.punchTimeUtc).toISOString()).toBe('2026-12-09T05:00:00.000Z');
    // The terminal's exact clock reading is kept (never shifted by the API
    // server's timezone) and sent to HR with the terminal's own offset.
    expect(row.punchTime).toBe('2026-12-09 08:00:00');
    const raw = h.dbQuery.mock.calls.find((c) => /INSERT INTO raw_punch_logs/.test(String(c[0])))!;
    expect(raw[1][7]).toBe('2026-12-09 08:00:00'); // device_time
    const sent = h.outboxCreate.mock.calls[0]![0].payload;
    expect(sent.punchTime).toBe('2026-12-09T08:00:00+03:00');
    expect(sent.punchTimeUtc).toBe('2026-12-09T05:00:00.000Z');
    expect(sent.metadata.terminalUtcOffset).toBe('+03:00');
  });

  it('a punch arriving by push AND pull gets the same fingerprint (stored once)', async () => {
    mockDevice(DEVICE_T11);
    const s = svc();
    await s.handleHikvisionPushForToken(token, EVENT);
    const pushFp = h.insertIdempotent.mock.calls[0]![0].eventFingerprint;
    // The pull poller ingests the ISAPI search shape of the same event.
    await (s as any).ingestHikvisionEvent(DEVICE_T11, {
      major: 5,
      minor: 76,
      time: '2026-12-09T08:00:00+03:00',
      employeeNoString: '7',
      serialNo: 99,
    });
    expect(h.insertIdempotent.mock.calls[1]![0].eventFingerprint).toBe(pushFp);
  });

  it('a replayed old punch (at/below the bookmark) is acknowledged, not stored or re-sent', async () => {
    mockDevice(DEVICE_T11, { rawMax: 2283 });
    const old = {
      ...EVENT,
      AccessControllerEvent: { ...EVENT.AccessControllerEvent, serialNo: 965 },
    };
    expect(await svc().handleHikvisionPushForToken(token, old)).toEqual({
      received: true,
      count: 0,
    });
    expect(h.insertIdempotent).not.toHaveBeenCalled();
    expect(h.outboxCreate).not.toHaveBeenCalled();
    expect(h.dbQuery.mock.calls.some((c) => /INSERT INTO raw_punch_logs/.test(String(c[0])))).toBe(
      false,
    );
  });

  it('the bookmark saved across a purge also stops the replay', async () => {
    mockDevice(DEVICE_T11, { rawMax: 10, checkpoint: 2283 });
    const old = {
      ...EVENT,
      AccessControllerEvent: { ...EVENT.AccessControllerEvent, serialNo: 2283 },
    };
    expect(await svc().handleHikvisionPushForToken(token, old)).toEqual({
      received: true,
      count: 0,
    });
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });

  it('a new live punch (above the bookmark) is stored and sent once', async () => {
    mockDevice(DEVICE_T11, { rawMax: 2283, checkpoint: 2283 });
    const live = {
      ...EVENT,
      AccessControllerEvent: { ...EVENT.AccessControllerEvent, serialNo: 2284 },
    };
    expect(await svc().handleHikvisionPushForToken(token, live)).toEqual({
      received: true,
      count: 1,
    });
    expect(h.insertIdempotent).toHaveBeenCalledTimes(1);
  });

  it('push never moves the bookmark (pull alone advances it)', async () => {
    mockDevice(DEVICE_T11, { rawMax: 100 });
    const s = svc();
    const live = {
      ...EVENT,
      AccessControllerEvent: { ...EVENT.AccessControllerEvent, serialNo: 500 },
    };
    await s.handleHikvisionPushForToken(token, live);
    expect(await (s as any).getSyncFloor(40)).toBe(100);
  });

  it('an event without a serial falls back to fingerprint de-duplication', async () => {
    mockDevice(DEVICE_T11, { rawMax: 2283 });
    const noSerial = {
      ...EVENT,
      AccessControllerEvent: { ...EVENT.AccessControllerEvent, serialNo: undefined },
    };
    expect(await svc().handleHikvisionPushForToken(token, noSerial)).toEqual({
      received: true,
      count: 1,
    });
  });

  it('heartbeats / door events (no employee) are acknowledged, nothing stored', async () => {
    mockDevice(DEVICE_T11);
    expect(
      await svc().handleHikvisionPushForToken(token, {
        dateTime: '2026-12-09T08:00:00+03:00',
        AccessControllerEvent: { majorEventType: 3, subEventType: 112 },
      }),
    ).toEqual({ received: true, count: 0 });
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });

  it('a duplicate push is acknowledged with count 0 (no second webhook)', async () => {
    mockDevice(DEVICE_T11);
    h.insertIdempotent.mockResolvedValue({ inserted: false, id: 1 });
    expect(await svc().handleHikvisionPushForToken(token, EVENT)).toEqual({
      received: true,
      count: 0,
    });
    expect(h.outboxCreate).not.toHaveBeenCalled();
  });

  it('an unknown / revoked token is a 404 and stores nothing', async () => {
    mockDevice(null);
    await expect(svc().handleHikvisionPushForToken(token, EVENT)).rejects.toThrow(
      NotFoundException,
    );
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });

  it('a malformed token is rejected before any database lookup', async () => {
    await expect(svc().handleHikvisionPushForToken('nope', EVENT)).rejects.toThrow(
      NotFoundException,
    );
    expect(h.dbQuery).not.toHaveBeenCalled();
  });

  it('a non-Hikvision device behind a token is not accepted', async () => {
    mockDevice({ ...DEVICE_T11, vendor: 'SUPREMA' });
    await expect(svc().handleHikvisionPushForToken(token, EVENT)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('a stopped terminal is acknowledged but not ingested', async () => {
    mockDevice({ ...DEVICE_T11, status: 'STOPPED' });
    expect(await svc().handleHikvisionPushForToken(token, EVENT)).toEqual({
      received: true,
      count: 0,
    });
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });

  it('untrusted bodies never crash the handler (SEC-8)', async () => {
    mockDevice(DEVICE_T11);
    for (const bad of ['{ not valid json', 42, true, null, undefined, '']) {
      expect(await svc().handleHikvisionPushForToken(token, bad as any)).toEqual({
        received: false,
        count: 0,
      });
    }
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });
});

describe('legacy shared push URL', () => {
  it('is retired (410) and never attributes events to a hardcoded organization', async () => {
    await expect(svc().handleLegacyHikvisionPush()).rejects.toThrow(GoneException);
    expect(h.dbQuery).not.toHaveBeenCalled();
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });
});
