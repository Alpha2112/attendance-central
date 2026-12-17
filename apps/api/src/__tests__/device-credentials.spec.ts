/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';

/**
 * Terminal passwords: encrypted at rest, decrypted only in memory to talk to
 * the terminal, never returned by the API.
 */
const h = vi.hoisted(() => ({
  repoFindById: vi.fn(),
  repoUpdate: vi.fn(),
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
    update = h.repoUpdate;
    delete = vi.fn();
  },
  OrganizationRepository: class {
    findById = vi.fn();
  },
}));
vi.mock('@attendance/adapter-hikvision', () => ({ HikvisionDeviceAdapter: class {} }));
vi.mock('@attendance/adapter-zkteco', () => ({ ZKTecoDeviceAdapter: class {} }));
vi.mock('@attendance/adapter-anviz', () => ({ AnvizDeviceAdapter: class {} }));
vi.mock('@attendance/adapter-suprema', () => ({ SupremaDeviceAdapter: class {} }));
vi.mock('@attendance/contracts', () => ({
  DeviceStatus: { ONLINE: 'ONLINE', OFFLINE: 'OFFLINE' },
}));

const C = await import('../modules/devices/device-credentials.js');
const { DevicesService } = await import('../modules/devices/devices.service.js');
const { DevicesController } = await import('../modules/devices/devices.controller.js');

const key = createHash('sha256').update('k1').digest();
const otherKey = createHash('sha256').update('k2').digest();

beforeEach(() => vi.clearAllMocks());

describe('device credential crypto', () => {
  it('round-trips and never stores the plaintext', () => {
    const enc = C.encryptSecret('s3cret!', key);
    expect(enc.startsWith('enc:v1:')).toBe(true);
    expect(enc).not.toContain('s3cret');
    expect(C.decryptSecret(enc, key)).toBe('s3cret!');
    expect(C.encryptSecret('s3cret!', key)).not.toBe(enc); // random IV
  });

  it('legacy plaintext still reads (backward compatible)', () => {
    expect(C.decryptSecret('legacy-pw', key)).toBe('legacy-pw');
  });

  it('a wrong key or tampered value reads as NO password (fail closed)', () => {
    const enc = C.encryptSecret('s3cret!', key);
    expect(C.decryptSecret(enc, otherKey)).toBeUndefined();
    expect(C.decryptSecret(enc.slice(0, -4) + 'AAAA', key)).toBeUndefined();
    expect(C.openDeviceMetadata({ password: enc, username: 'u' }, otherKey)).toEqual({
      username: 'u',
    });
  });

  it('sealing is idempotent and leaves other fields alone', () => {
    const sealed = C.sealDeviceMetadata({ password: 'pw', username: 'u', useHttps: true }, key);
    expect(C.isEncryptedSecret(sealed['password'])).toBe(true);
    expect(sealed).toMatchObject({ username: 'u', useHttps: true });
    expect(C.sealDeviceMetadata(sealed, key)).toEqual(sealed);
    expect(C.openDeviceMetadata(sealed, key)['password']).toBe('pw');
  });

  it('redaction drops the password and reports hasPassword', () => {
    expect(C.redactDeviceMetadata({ password: 'x', username: 'u' })).toEqual({
      username: 'u',
      hasPassword: true,
    });
    expect(C.redactDeviceMetadata(null)).toEqual({ hasPassword: false });
  });
});

describe('device API never returns the password', () => {
  const row = { id: 1, tenant_id: 100, metadata: { username: 'admin', password: 'enc:v1:abc' } };
  const service = {
    findAll: vi.fn(async () => [row]),
    findById: vi.fn(async () => row),
    create: vi.fn(async () => row),
    update: vi.fn(async () => row),
  } as any;
  const ctrl = new DevicesController(service);
  const T = { userId: 1, tenantId: 100, organizationId: 10, scope: 'TENANT' } as any;

  it.each([
    ['list', () => ctrl.findAll(T).then((r) => r[0])],
    ['get', () => ctrl.findOne(1, T)],
    ['create', () => ctrl.create({} as any, T)],
    ['update', () => ctrl.update(1, {} as any, T)],
  ])('%s', async (_name, call) => {
    const out: any = await call();
    expect(JSON.stringify(out)).not.toContain('password"');
    expect(out.metadata).toEqual({ username: 'admin', hasPassword: true });
  });
});

describe('DevicesService stores passwords encrypted', () => {
  const entitlements = {
    activeViolation: vi.fn().mockResolvedValue(null),
    deviceModelViolation: vi.fn().mockResolvedValue(null),
  } as any;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;

  it('update encrypts a new password before it reaches the database', async () => {
    h.repoFindById.mockResolvedValue({ id: 7, tenant_id: null, metadata: {} });
    const svc = new DevicesService({ query: vi.fn() } as any, logger, entitlements);
    await svc.update(7, { password: 'n3w-pass' } as any);
    const saved = h.repoUpdate.mock.calls[0]![1].metadata;
    expect(C.isEncryptedSecret(saved.password)).toBe(true);
    expect(C.decryptSecret(saved.password)).toBe('n3w-pass');
  });

  it('any update also seals a legacy plaintext password', async () => {
    h.repoFindById.mockResolvedValue({ id: 7, tenant_id: null, metadata: { password: 'old' } });
    const svc = new DevicesService({ query: vi.fn() } as any, logger, entitlements);
    await svc.update(7, { name: 'Gate' } as any);
    const saved = h.repoUpdate.mock.calls[0]![1].metadata;
    expect(C.isEncryptedSecret(saved.password)).toBe(true);
    expect(C.decryptSecret(saved.password)).toBe('old');
  });
});

describe('credential key self-check', () => {
  it('counts encrypted passwords the current key cannot open (plaintext ignored)', () => {
    const good = C.encryptSecret('a', key);
    const bad = C.encryptSecret('b', otherKey);
    expect(
      C.countUndecryptable(
        [{ password: good }, JSON.stringify({ password: bad }), { password: 'plain' }, null],
        key,
      ),
    ).toBe(1);
  });

  it('warns at boot (never throws) when some passwords are undecryptable', async () => {
    const bad = C.encryptSecret('b', otherKey);
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
    const db = { query: vi.fn(async () => [{ metadata: { password: bad } }]) } as any;
    const svc = new DevicesService(db, logger, {} as any);
    await svc.onApplicationBootstrap();
    expect(logger.warn).toHaveBeenCalledWith(
      { undecryptable: 1 },
      expect.stringMatching(/DEVICE_CREDENTIALS_KEY/),
    );
    const failing = new DevicesService(
      { query: vi.fn(async () => Promise.reject(new Error('db down'))) } as any,
      logger,
      {} as any,
    );
    await expect(failing.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});

describe('terminal push URLs', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
  const T = { userId: 1, tenantId: 100, organizationId: 10, scope: 'TENANT' } as any;
  const okPlan = { activeViolation: vi.fn().mockResolvedValue(null) } as any;
  const expiredPlan = {
    activeViolation: vi.fn().mockResolvedValue({
      message: 'Your subscription has expired.',
      error: 'SUBSCRIPTION_EXPIRED',
      planCode: 'PRO',
    }),
  } as any;

  it('creates a token, stores ONLY its hash, returns the URL path once', async () => {
    h.repoFindById.mockResolvedValue({ id: 40, tenant_id: 100, vendor: 'HIKVISION' });
    const query = vi.fn().mockResolvedValue({ affectedRows: 1 });
    const out = await new DevicesService({ query } as any, logger, okPlan).createPushToken(40, T);
    expect(out.path).toBe(`/api/v1/punches/push/hikvision/${out.token}`);
    const [sql, params] = query.mock.calls[0]!;
    expect(String(sql)).toMatch(/SET push_token_hash = \?/);
    expect(params[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(params[0]).not.toBe(out.token);
    expect(params[1]).toBe(40);
  });

  it('is Hikvision / ZKTeco only', async () => {
    h.repoFindById.mockResolvedValue({ id: 8, tenant_id: 100, vendor: 'SUPREMA' });
    await expect(
      new DevicesService({ query: vi.fn() } as any, logger, okPlan).createPushToken(8, T),
    ).rejects.toThrow(/only available for Hikvision and ZKTeco/);
  });

  it('ZKTeco push needs a serial number and returns the fixed /iclock path, no token', async () => {
    h.repoFindById.mockResolvedValue({
      id: 41,
      tenant_id: 100,
      vendor: 'ZKTECO',
      serial_number: '',
    });
    const query = vi.fn().mockResolvedValue([]);
    const svc = new DevicesService({ query } as any, logger, okPlan);
    await expect(svc.createPushToken(41, T)).rejects.toThrow(/serial number/);

    h.repoFindById.mockResolvedValue({
      id: 41,
      tenant_id: 100,
      vendor: 'ZKTECO',
      serial_number: 'CGXH201260001',
    });
    const out = await svc.createPushToken(41, T);
    expect(out).toMatchObject({ token: '', path: '/iclock/cdata' });
  });

  it('a ZKTeco serial already used by another push-enabled terminal is refused without saying where', async () => {
    h.repoFindById.mockResolvedValue({
      id: 41,
      tenant_id: 100,
      vendor: 'ZKTECO',
      serial_number: 'CGXH201260001',
    });
    const query = vi.fn().mockResolvedValueOnce([{ id: 77 }]);
    const err = await new DevicesService({ query } as any, logger, okPlan)
      .createPushToken(41, T)
      .catch((e: Error) => e);
    expect(String((err as Error).message)).toMatch(/can't be turned on/);
    expect(String((err as Error).message)).not.toMatch(/77|tenant|workspace/i);
    expect(query.mock.calls.some(([sql]) => /SET push_token_hash/.test(String(sql)))).toBe(false);
  });

  it('another tenant’s terminal is a 404', async () => {
    h.repoFindById.mockResolvedValue({ id: 9, tenant_id: 999, vendor: 'HIKVISION' });
    await expect(
      new DevicesService({ query: vi.fn() } as any, logger, okPlan).createPushToken(9, T),
    ).rejects.toThrow(/not found/i);
  });

  it('creating is blocked on an expired plan; revoking is still allowed', async () => {
    h.repoFindById.mockResolvedValue({ id: 40, tenant_id: 100, vendor: 'HIKVISION' });
    const query = vi.fn().mockResolvedValue({ affectedRows: 1 });
    const svc = new DevicesService({ query } as any, logger, expiredPlan);
    await expect(svc.createPushToken(40, T)).rejects.toThrow(/expired/i);
    expect(query).not.toHaveBeenCalled();
    await expect(svc.revokePushToken(40, T)).resolves.toEqual({ success: true });
    expect(String(query.mock.calls[0]![0])).toMatch(/push_token_hash = NULL/);
  });

  it('device responses expose hasPushToken, never the hash', () => {
    const pub = C.toPublicDevice({ id: 1, metadata: {}, push_token_hash: 'a'.repeat(64) } as any);
    expect(pub.hasPushToken).toBe(true);
    expect('push_token_hash' in pub).toBe(false);
  });
});
