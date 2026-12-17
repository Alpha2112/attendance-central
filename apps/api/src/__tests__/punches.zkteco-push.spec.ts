/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

/**
 * ZKTeco ADMS push: the terminal is accepted only by the serial number of ONE
 * push-enabled ZKTeco device; rows carry the terminal's wall time, turned into
 * an instant with the device timezone; storage is idempotent; a failed row makes
 * the terminal retry (no bookmark advance); history before registration is
 * skipped; Check now queues a re-send command.
 */
const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  findById: vi.fn(),
  updateStatus: vi.fn(),
  findMapping: vi.fn(),
  insertIdempotent: vi.fn(),
  outboxCreate: vi.fn(),
  publish: vi.fn(),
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

const { PunchesService } = await import('../modules/punches/punches.service.js');
const { resetAdmsPresence, admsSeenRecently, buildAdmsOptionsReply } =
  await import('../modules/punches/zkteco-adms.js');
const { instantFromWallInZone } = await import('../modules/punches/terminal-time.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const svc = (): any =>
  new PunchesService(
    { query: h.dbQuery } as any,
    logger,
    { publish: h.publish } as any,
    { activeViolation: async () => null } as any,
  );

const DEVICE = {
  id: 30,
  tenant_id: 3,
  organization_id: 5,
  device_code: 'DEV-ZK-01',
  serial_number: 'CGXH201260001',
  vendor: 'ZKTECO',
  status: 'ONLINE',
  timezone: 'Africa/Addis_Ababa', // UTC+3, no DST
  push_token_hash: 'a'.repeat(64),
  created_at: new Date('2026-12-16T00:00:00Z'),
  branch_id: null,
  metadata: {},
};
const TENANT = { userId: 1, organizationId: 5, tenantId: 3, scope: 'TENANT' as const };
const OTHER_TENANT = { userId: 2, organizationId: 6, tenantId: 4, scope: 'TENANT' as const };
const Q = { SN: DEVICE.serial_number, table: 'ATTLOG', Stamp: '9001' };

const routeDb = (opts: { devices?: any[]; existing?: boolean; stamp?: number | null } = {}) =>
  h.dbQuery.mockImplementation((sql: string) => {
    if (/FROM devices\s+WHERE serial_number/.test(sql))
      return Promise.resolve(opts.devices ?? [DEVICE]);
    if (/SELECT 1 FROM attendance_logs WHERE event_fingerprint/.test(sql))
      return Promise.resolve(opts.existing ? [{ 1: 1 }] : []);
    if (/INSERT INTO raw_punch_logs/.test(sql)) return Promise.resolve({ insertId: 11 });
    if (/SELECT zk_attlog_stamp/.test(sql))
      return Promise.resolve(opts.stamp != null ? [{ s: opts.stamp }] : []);
    return Promise.resolve([]);
  });
const stampWrites = () =>
  h.dbQuery.mock.calls.filter(([sql]) => /INSERT INTO device_sync_checkpoints/.test(sql));

beforeEach(() => {
  vi.clearAllMocks();
  resetAdmsPresence();
  h.findById.mockResolvedValue(DEVICE);
  h.findMapping.mockResolvedValue({ external_employee_id: 'EMP-001' });
  h.insertIdempotent.mockResolvedValue({ inserted: true, id: 1 });
  routeDb();
});

describe('ZKTeco ADMS terminal identity', () => {
  it('an unknown serial number gets a 404 (null) and nothing is read or stored', async () => {
    routeDb({ devices: [] });
    const s = svc();
    expect(await s.admsHandshake({ SN: 'NOPE123' })).toBeNull();
    expect(await s.admsUpload({ ...Q, SN: 'NOPE123' }, '1\t2026-12-16 09:00:00\t0\t1')).toBeNull();
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });

  it('a serial shared by two push-enabled terminals is refused, never guessed', async () => {
    routeDb({ devices: [DEVICE, { ...DEVICE, id: 31, tenant_id: 4 }] });
    expect(await svc().admsHandshake({ SN: DEVICE.serial_number })).toBeNull();
  });

  it('a malformed serial never reaches the database', async () => {
    expect(await svc().admsHandshake({ SN: "x' OR 1=1 --" })).toBeNull();
    expect(h.dbQuery).not.toHaveBeenCalled();
  });

  it('the handshake returns the saved bookmark (None before the first batch) and marks the terminal ONLINE', async () => {
    const s = svc();
    expect(await s.admsHandshake({ SN: DEVICE.serial_number })).toContain('ATTLOGStamp=None');
    routeDb({ stamp: 9001 });
    expect(await s.admsHandshake({ SN: DEVICE.serial_number })).toContain('ATTLOGStamp=9001');
    expect(admsSeenRecently(DEVICE.id)).toBe(true);
    expect(h.updateStatus).toHaveBeenCalledWith(DEVICE.id, 'ONLINE', expect.any(Date));
  });

  it('a STOPPED terminal is never switched back ONLINE and stores nothing', async () => {
    routeDb({ devices: [{ ...DEVICE, status: 'STOPPED' }] });
    const r = await svc().admsUpload(Q, '1\t2026-12-16 09:00:00\t0\t1');
    expect(r).toEqual({ status: 200, text: 'OK' });
    expect(h.updateStatus).not.toHaveBeenCalled();
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });
});

describe('ZKTeco ADMS upload', () => {
  it('stores a row at the terminal wall time with the device timezone, enqueues the webhook and saves the bookmark', async () => {
    const r = await svc().admsUpload(Q, '1\t2026-12-16 09:00:00\t0\t15\t0\t0\t0\n');
    expect(r).toEqual({ status: 200, text: 'OK' });

    const row = h.insertIdempotent.mock.calls[0]![0];
    expect(row.punchTime).toBe('2026-12-16 09:00:00');
    expect(row.punchTimeUtc.toISOString()).toBe('2026-12-16T06:00:00.000Z');
    expect(row.source).toBe('PUSH');
    expect(row.employeeId).toBe('EMP-001');
    expect(row.tenantId).toBe(3);
    const payload = h.outboxCreate.mock.calls[0]![0].payload;
    expect(payload.punchTime).toBe('2026-12-16T09:00:00+03:00');
    expect(payload.punchTimeUtc).toBe('2026-12-16T06:00:00.000Z');
    expect(stampWrites()[0]![1]).toEqual([DEVICE.id, 9001]);
  });

  it('skips rows from before the terminal was registered (a fresh terminal sends its whole log)', async () => {
    const r = await svc().admsUpload(Q, '1\t2026-11-01 09:00:00\t0\t1\n');
    expect(r).toEqual({ status: 200, text: 'OK' });
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });

  it('a row already stored is a duplicate: no raw row, no second webhook', async () => {
    routeDb({ existing: true });
    await svc().admsUpload(Q, '1\t2026-12-16 09:00:00\t0\t1');
    expect(h.dbQuery.mock.calls.some(([sql]) => /INSERT INTO raw_punch_logs/.test(sql))).toBe(
      false,
    );
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });

  it('a row that fails to save makes the terminal retry the batch and does not move the bookmark', async () => {
    h.insertIdempotent
      .mockResolvedValueOnce({ inserted: true })
      .mockRejectedValueOnce(new Error('db down'));
    const r = await svc().admsUpload(
      Q,
      '1\t2026-12-16 09:00:00\t0\t1\n2\t2026-12-16 09:01:00\t0\t1',
    );
    expect(r?.status).toBe(503);
    expect(r?.text).not.toMatch(/^OK/);
    expect(stampWrites()).toHaveLength(0);
  });

  it('other tables (operation log, photos) are acknowledged and ignored', async () => {
    const r = await svc().admsUpload({ ...Q, table: 'OPERLOG' }, 'OPLOG 4\t0\t2026-12-16 09:00:00');
    expect(r).toEqual({ status: 200, text: 'OK' });
    expect(h.insertIdempotent).not.toHaveBeenCalled();
  });
});

describe('ZKTeco Check now', () => {
  it('queues one re-send command, handed over on the next poll only', async () => {
    const s = svc();
    await s.admsPoll({ SN: DEVICE.serial_number }); // terminal checks in
    const res = await s.syncFromDevice(DEVICE.id, TENANT);
    expect(res.success).toBe(true);
    expect(res.message).toMatch(/re-send/);
    const cmd = await s.admsPoll({ SN: DEVICE.serial_number });
    expect(cmd).toMatch(
      /^C:\d+:DATA QUERY ATTLOG StartTime=\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\tEndTime=/,
    );
    expect(await s.admsPoll({ SN: DEVICE.serial_number })).toBe('OK');
  });

  it('refuses while the terminal has not checked in recently', async () => {
    await expect(svc().syncFromDevice(DEVICE.id, TENANT)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('asks to turn push on first when it is off', async () => {
    h.findById.mockResolvedValue({ ...DEVICE, push_token_hash: null });
    await expect(svc().syncFromDevice(DEVICE.id, TENANT)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('another workspace gets a 404', async () => {
    await expect(svc().syncFromDevice(DEVICE.id, OTHER_TENANT)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('ZKTeco time + protocol helpers', () => {
  it('wall time → instant follows DST in the device zone', () => {
    expect(instantFromWallInZone('2026-07-01 09:00:00', 'America/New_York')!.iso).toBe(
      '2026-07-01T09:00:00-04:00',
    );
    expect(
      instantFromWallInZone('2026-12-01 09:00:00', 'America/New_York')!.instant.toISOString(),
    ).toBe('2026-12-01T14:00:00.000Z');
    expect(instantFromWallInZone('2026-13-45 09:00:00', 'UTC')).toBeNull();
    expect(instantFromWallInZone('2026-12-01 09:00:00', 'Not/AZone')!.offset).toBe('+00:00');
  });

  it('the options reply switches on realtime attendance upload only', () => {
    const text = buildAdmsOptionsReply('SN1', null);
    expect(text).toContain('GET OPTION FROM: SN1');
    expect(text).toContain('Realtime=1');
    expect(text).toContain('TransFlag=TransData AttLog');
  });
});
