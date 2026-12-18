/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Anviz connection test: the terminal clock it reads is checked against the
 * timezone the punches will be read in, and same-offset zones are suggested
 * when they disagree. The probe of edited settings checks the stored zone when
 * the form sends none.
 */
const h = vi.hoisted(() => ({
  repoFindById: vi.fn(),
  testConnection: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  bindToConnection: (conn: unknown) => conn,
  runInTransaction: async (_db: unknown, fn: (c: unknown) => unknown) => fn({}),
  DeviceRepository: class {
    findById = h.repoFindById;
    findAll = vi.fn();
    findByOrgAndCode = vi.fn();
    create = vi.fn();
    update = vi.fn();
    updateStatus = vi.fn();
    delete = vi.fn();
  },
  OrganizationRepository: class {
    findById = vi.fn();
  },
}));
vi.mock('@attendance/adapter-hikvision', () => ({ HikvisionDeviceAdapter: class {} }));
vi.mock('@attendance/adapter-zkteco', () => ({ ZKTecoDeviceAdapter: class {} }));
vi.mock('@attendance/adapter-suprema', () => ({ SupremaDeviceAdapter: class {} }));
vi.mock('@attendance/adapter-anviz', () => ({
  AnvizDeviceAdapter: class {
    testConnection = h.testConnection;
  },
}));

const { DevicesService } = await import('../modules/devices/devices.service.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const entitlements = {
  activeViolation: vi.fn().mockResolvedValue(null),
  deviceModelViolation: vi.fn().mockResolvedValue(null),
} as any;
const svc = () => new DevicesService({ query: vi.fn() } as any, logger, entitlements);
const PROBE = { vendor: 'ANVIZ', host: '192.168.1.50', port: 5010 } as any;
// The terminal shows Addis Ababa time (UTC+3) at 05:00Z.
const clockReads = (terminalTime: string) =>
  h.testConnection.mockResolvedValue({ success: true, latencyMs: 9, details: { terminalTime } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-17T05:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('Anviz connection test — timezone check', () => {
  it('confirms a timezone that matches the terminal clock', async () => {
    clockReads('2026-12-17 08:00:05');
    const r = await svc().probeDevice({ ...PROBE, timezone: 'Africa/Addis_Ababa' });
    expect(r.success).toBe(true);
    expect(r.details!['timezoneCheck']).toMatchObject({
      terminalOffset: '+03:00',
      configuredZone: 'Africa/Addis_Ababa',
      matches: true,
      suggestions: [],
    });
  });

  it('suggests zones when the timezone disagrees (no zone sent = UTC)', async () => {
    clockReads('2026-12-17 08:00:05');
    const r = await svc().probeDevice({ ...PROBE });
    const check = r.details!['timezoneCheck'] as any;
    expect(check).toMatchObject({
      configuredZone: 'UTC',
      terminalOffset: '+03:00',
      matches: false,
    });
    expect(check.suggestions).toContain('Africa/Addis_Ababa');
  });

  it('edited-settings probe checks the stored zone when the form sends none', async () => {
    h.repoFindById.mockResolvedValue({
      id: 9,
      tenant_id: null,
      vendor: 'ANVIZ',
      host: '192.168.1.50',
      port: 5010,
      device_code: 'ANV-1',
      name: 'Gate',
      timezone: 'Africa/Addis_Ababa',
      metadata: {},
    });
    clockReads('2026-12-17 08:00:05');
    const r = await svc().probeEditedSettings(9, { vendor: 'ANVIZ' } as any);
    expect(r.details!['timezoneCheck']).toMatchObject({
      configuredZone: 'Africa/Addis_Ababa',
      matches: true,
    });
  });

  it('a failed test carries no timezone check', async () => {
    h.testConnection.mockResolvedValue({ success: false, error: 'could not be reached' });
    const r = await svc().probeDevice({ ...PROBE, timezone: 'UTC' });
    expect(r.success).toBe(false);
    expect(r.details?.['timezoneCheck']).toBeUndefined();
  });
});
