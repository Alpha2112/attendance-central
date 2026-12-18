/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';

/**
 * /punches page hardening: server-side CSV export, workspace-only confirmed
 * purge, 404-on-foreign delete, expiry on destructive actions, queued webhooks
 * never cancelled, no built-in device credentials.
 */
const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  txQuery: vi.fn(),
  publish: vi.fn(),
  isapi: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  DeviceRepository: class {
    findById = vi.fn();
    findByOrgAndCode = vi.fn();
    findAll = vi.fn();
  },
  AttendanceLogRepository: class {},
  DeviceEmployeeMappingRepository: class {},
  OutboxRepository: class {},
  runInTransaction: async (_db: unknown, fn: (c: unknown) => unknown) => fn({}),
  bindToConnection: () => ({ query: h.txQuery }),
}));
vi.mock('@attendance/adapter-hikvision', () => ({
  ISAPIClient: class {
    constructor(...args: unknown[]) {
      h.isapi(...args);
    }
  },
}));
vi.mock('@attendance/adapter-suprema', () => ({ SupremaDeviceAdapter: class {} }));

const { PunchesService } = await import('../modules/punches/punches.service.js');
const { csvCell, toPunchCsv, MAX_EXPORT_ROWS } = await import('../modules/punches/punch-export.js');
const { PunchesController } = await import('../modules/punches/punches.controller.js');
const { PurgePunchesSchema } = await import('../modules/punches/dto/punches.schema.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const db = { query: h.dbQuery } as any;
const kafka = { publish: h.publish } as any;
const expired = {
  message: 'Your subscription has expired.',
  error: 'SUBSCRIPTION_EXPIRED',
  planCode: 'PRO',
};
const planOk = { activeViolation: vi.fn(async () => null) } as any;
const planExpired = () => ({ activeViolation: vi.fn(async () => expired) }) as any;
const audit = { record: vi.fn() };
const svc = (plan: any = planOk) => new PunchesService(db, logger, kafka, plan, audit as any);

const TENANT = { userId: 5, scope: 'TENANT', tenantId: 11, organizationId: 21 } as any;
const PLATFORM = { userId: 1, scope: 'PLATFORM', tenantId: 1, organizationId: 1 } as any;
const PLATFORM_IN_WS = {
  userId: 1,
  scope: 'PLATFORM',
  tenantId: 1,
  organizationId: 21,
  workspaceTenantId: 11,
} as any;

const row = (over: Record<string, unknown> = {}) => ({
  id: 1,
  event_date: '2026-12-01',
  employee_id: 'E1',
  device_id: 7,
  vendor: 'hikvision',
  punch_type: 'IN',
  verification_type: 'FACE',
  punch_time: '2026-12-01T08:00:00Z',
  punch_time_utc: '2026-12-01T08:00:00Z',
  received_at: '2026-12-01T08:00:01Z',
  source: 'PULL',
  sync_mode: 'AUTOMATIC',
  event_fingerprint: 'fp1',
  device_code: 'DEV-A',
  mapping_metadata: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.dbQuery.mockResolvedValue([]);
  h.txQuery.mockResolvedValue({ affectedRows: 0 });
});

describe('CSV escaping', () => {
  it('quotes commas/quotes/newlines and neutralises formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe(`"'+1"`);
    expect(csvCell('@cmd')).toBe(`"'@cmd"`);
    expect(csvCell(null)).toBe('');
  });

  it('builds a header row + one line per punch', () => {
    const csv = toPunchCsv([
      {
        id: 1,
        eventDate: 'd',
        employeeId: 'E1',
        employeeName: '=evil',
        department: 'Ops',
        deviceCode: 'DEV',
        vendor: 'V',
        punchType: 'IN',
        verificationType: 'FACE',
        punchTime: 't',
        punchTimeUtc: 'u',
        source: 'PULL',
        syncMode: 'MANUAL',
        fingerprint: 'fp',
      },
    ]);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^ID,Event Date,/);
    expect(lines[1]).toContain(`"'=evil"`);
    expect(lines[1]).toContain('Manual');
  });
});

describe('exportCsv', () => {
  it('is tenant-scoped, uses the list filters, and is not page-limited', async () => {
    h.dbQuery.mockResolvedValue([row(), row({ id: 2 })]);
    const out = await svc().exportCsv({ employeeId: 'E1' } as any, TENANT);
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(String(sql)).toMatch(/a\.tenant_id = \?/);
    expect(String(sql)).toMatch(/a\.employee_id = \?/);
    expect(params).toEqual([11, 'E1', MAX_EXPORT_ROWS + 1]);
    expect(out.rows).toBe(2);
    expect(out.truncated).toBe(false);
  });

  it('flags truncation past the safety cap', async () => {
    h.dbQuery.mockResolvedValue(
      Array.from({ length: MAX_EXPORT_ROWS + 1 }, (_, i) => row({ id: i })),
    );
    const out = await svc().exportCsv({} as any, TENANT);
    expect(out.rows).toBe(MAX_EXPORT_ROWS);
    expect(out.truncated).toBe(true);
  });

  it('route needs punches.export + the `export` plan feature (FeatureGuard)', () => {
    const fn = PunchesController.prototype.exportCsv;
    expect(Reflect.getMetadata('requireFeature', fn)).toBe('export');
    const perms = Reflect.getMetadataKeys(fn)
      .map((k) => Reflect.getMetadata(k, fn))
      .flat();
    expect(perms).toContain('punches.export');
  });
});

describe('purgeLogs', () => {
  it('requires explicit confirmation', async () => {
    await expect(svc().purgeLogs(TENANT, {})).rejects.toThrow(BadRequestException);
    expect(h.txQuery).not.toHaveBeenCalled();
  });

  it('refuses an unconfined platform admin (no workspace)', async () => {
    await expect(svc().purgeLogs(PLATFORM, { confirm: true })).rejects.toThrow(ForbiddenException);
    expect(h.txQuery).not.toHaveBeenCalled();
  });

  it('is blocked for an expired tenant', async () => {
    await expect(svc(planExpired()).purgeLogs(TENANT, { confirm: true })).rejects.toThrow(
      ForbiddenException,
    );
    expect(h.txQuery).not.toHaveBeenCalled();
  });

  it('platform admin in the workspace may purge on an expired plan, audited', async () => {
    h.txQuery.mockImplementation((sql: string) =>
      Promise.resolve(/^\s*SELECT/i.test(sql) ? [] : { affectedRows: 0 }),
    );
    await svc(planExpired()).purgeLogs(PLATFORM_IN_WS, { confirm: true });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SUBSCRIPTION_OVERRIDE', resourceId: 'punches.purge' }),
    );
  });

  it('keeps anything not fully delivered, saves checkpoints first, one tx, audited', async () => {
    h.txQuery.mockImplementation((sql: string) => {
      if (/FROM raw_punch_logs/.test(sql) && /^\s*SELECT/i.test(sql))
        return Promise.resolve([
          { device_id: 7, hik_serial: 120, suprema_log_id: null },
          { device_id: 8, hik_serial: null, suprema_log_id: null },
        ]);
      if (/^\s*SELECT o\.event_id/i.test(sql)) return Promise.resolve([{ event_id: 'fpA' }]);
      return Promise.resolve({ affectedRows: 3 });
    });
    const out = await svc().purgeLogs(TENANT, { confirm: true });
    const sqls = h.txQuery.mock.calls.map((c) => String(c[0]));
    const select = h.txQuery.mock.calls.find((c) => /SELECT o\.event_id/.test(String(c[0])))!;
    // Only fully-delivered events: published AND every receiver has a SUCCESS.
    expect(String(select[0])).toMatch(/o\.status = 'PUBLISHED'/);
    expect(String(select[0])).toMatch(/y\.status = 'SUCCESS'/);
    expect(select[1]).toEqual([11, 11]);
    // Checkpoint saved for device 7 (device 8 had no marks) BEFORE raw rows go.
    const cpIdx = sqls.findIndex((q) => /INSERT INTO device_sync_checkpoints/.test(q));
    const rawIdx = sqls.findIndex((q) => /DELETE FROM raw_punch_logs/.test(q));
    expect(cpIdx).toBeGreaterThanOrEqual(0);
    expect(cpIdx).toBeLessThan(rawIdx);
    const cps = h.txQuery.mock.calls.filter((c) =>
      /INSERT INTO device_sync_checkpoints/.test(String(c[0])),
    );
    expect(cps).toHaveLength(1);
    expect(cps[0]![1]).toEqual([7, 120, null]);
    expect(String(cps[0]![0])).toMatch(/GREATEST/);
    // All deletes ran on the transaction connection, none on the pool.
    expect(h.dbQuery.mock.calls.some((c) => /DELETE/i.test(String(c[0])))).toBe(false);
    const outboxDelete = h.txQuery.mock.calls.find((c) =>
      /DELETE FROM outbox_events/.test(String(c[0])),
    );
    expect(outboxDelete![1]).toEqual(['fpA']);
    expect(out.deleted).toEqual({
      attendanceLogs: 3,
      rawLogs: 3,
      outboxEvents: 3,
      deliveryAttempts: 3,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PUNCH_LOGS_PURGED', tenantId: 11 }),
    );
  });

  it('purge body schema accepts a missing body (service then asks for confirm)', () => {
    expect(PurgePunchesSchema.safeParse(undefined).success).toBe(true);
    expect(PurgePunchesSchema.safeParse({ confirm: 'yes' }).success).toBe(false);
  });
});

describe('deletePunchLog', () => {
  it('another tenant’s or a missing punch is a 404 (nothing deleted)', async () => {
    h.dbQuery.mockResolvedValue([]);
    await expect(svc().deletePunchLog(9, TENANT)).rejects.toThrow(NotFoundException);
    expect(h.txQuery).not.toHaveBeenCalled();
  });

  it('is blocked for an expired tenant (after the ownership check)', async () => {
    h.dbQuery.mockResolvedValue([{ id: 9, event_fingerprint: 'fp' }]);
    await expect(svc(planExpired()).deletePunchLog(9, TENANT)).rejects.toThrow(ForbiddenException);
    expect(h.txQuery).not.toHaveBeenCalled();
  });

  it('keeps a queued webhook (outbox untouched), still deletes the punch', async () => {
    h.dbQuery.mockResolvedValue([{ id: 9, event_fingerprint: 'fp' }]);
    h.txQuery.mockImplementation((sql: string) =>
      Promise.resolve(/^\s*SELECT/i.test(sql) ? [] : { affectedRows: 1 }),
    );
    await expect(svc().deletePunchLog(9, TENANT)).resolves.toEqual({ success: true, id: 9 });
    const sqls = h.txQuery.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((q) => /DELETE FROM outbox_events/.test(q))).toBe(false);
    expect(
      sqls.some((q) => /DELETE FROM attendance_logs WHERE id = \? AND tenant_id = \?/.test(q)),
    ).toBe(true);
  });

  it('removes only fully-delivered history with the punch', async () => {
    h.dbQuery.mockResolvedValue([{ id: 9, event_fingerprint: 'fp' }]);
    h.txQuery.mockImplementation((sql: string) =>
      Promise.resolve(/^\s*SELECT/i.test(sql) ? [{ event_id: 'fp' }] : { affectedRows: 1 }),
    );
    await svc().deletePunchLog(9, TENANT);
    const sqls = h.txQuery.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((q) => /DELETE FROM delivery_attempts/.test(q))).toBe(true);
    expect(sqls.some((q) => /DELETE FROM outbox_events/.test(q))).toBe(true);
  });
});

describe('reemitToKafka (deprecated)', () => {
  it('is blocked for an expired tenant', async () => {
    h.dbQuery.mockResolvedValue([row({ org_code: 'ORG' })]);
    await expect(svc(planExpired()).reemitToKafka(1, TENANT)).rejects.toThrow(ForbiddenException);
    expect(h.publish).not.toHaveBeenCalled();
  });
});

describe('device credentials fail closed', () => {
  const device = (meta: Record<string, unknown> | null, host: string | null = '10.0.0.5') =>
    ({ id: 7, device_code: 'DEV-A', vendor: 'HIKVISION', host, port: 80, metadata: meta }) as any;

  it('a terminal without a stored password is skipped, never tried with defaults', async () => {
    await expect((svc() as any).runDeviceSync(device({ username: 'admin' }))).rejects.toThrow(
      /no stored connection details/,
    );
    expect(h.isapi).not.toHaveBeenCalled();
  });

  it('a terminal without a host is skipped', async () => {
    await expect((svc() as any).runDeviceSync(device({ password: 'x' }, null))).rejects.toThrow(
      /no stored connection details/,
    );
    expect(h.isapi).not.toHaveBeenCalled();
  });
});

describe('sync resume points survive a purge', () => {
  it('Hikvision floor = max(raw_punch_logs, saved checkpoint)', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (/device_sync_checkpoints/.test(sql)) return Promise.resolve([{ v: 500 }]);
      if (/FROM raw_punch_logs/.test(sql)) return Promise.resolve([{ maxSerial: null }]);
      return Promise.resolve([]);
    });
    expect(await (svc() as any).getSyncFloor(7)).toBe(500);
  });

  it('raw rows above the checkpoint still win', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (/device_sync_checkpoints/.test(sql)) return Promise.resolve([{ v: 500 }]);
      if (/FROM raw_punch_logs/.test(sql)) return Promise.resolve([{ maxSerial: 650 }]);
      return Promise.resolve([]);
    });
    expect(await (svc() as any).getSyncFloor(7)).toBe(650);
  });

  it('Suprema cursor also honours the checkpoint', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (/device_sync_checkpoints/.test(sql)) return Promise.resolve([{ v: 42 }]);
      return Promise.resolve([{ maxId: null }]);
    });
    expect(await (svc() as any).getSupremaCursor(8)).toBe(42);
  });

  it('a missing checkpoint table (pre-migration) falls back to today’s behaviour', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (/device_sync_checkpoints/.test(sql)) return Promise.reject(new Error('no table'));
      return Promise.resolve([{ maxSerial: 9 }]);
    });
    expect(await (svc() as any).getSyncFloor(7)).toBe(9);
  });
});

describe('server-side list filters', () => {
  it('vendor / punch type / sync mode narrow the list, count and export', async () => {
    h.dbQuery.mockResolvedValue([]);
    await svc().exportCsv(
      { vendor: 'hikvision', punchType: 'IN', syncMode: 'MANUAL' } as any,
      TENANT,
    );
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(String(sql)).toMatch(/UPPER\(a\.vendor\) = \?/);
    expect(String(sql)).toMatch(/a\.punch_type = \?/);
    expect(String(sql)).toMatch(/COALESCE\(a\.sync_mode, 'AUTOMATIC'\) = \?/);
    expect(params).toEqual([11, 'HIKVISION', 'IN', 'MANUAL', MAX_EXPORT_ROWS + 1]);
  });
});
