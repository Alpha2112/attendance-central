import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenException } from '@nestjs/common';

/**
 * Subscription enforcement on device writes (/devices page):
 *  - create respects device count + vendor/model caps under a per-tenant lock
 *    (parallel registrations can't overshoot the cap);
 *  - edit re-checks vendor/model when they change (closes the
 *    register-allowed-then-edit bypass), and the code-upsert path is enforced;
 *  - expired subscription blocks create/edit/delete/start but allows STOPPED;
 *  - a platform admin confined to a workspace is allowed but audited;
 *  - grandfathered / unconfined calls are untouched.
 * DB, repos and entitlements are in-memory fakes — the concern is the service.
 */

interface Dev {
  id: number;
  tenant_id: number | null;
  organization_id: number;
  device_code: string;
  vendor: string;
  model: string | null;
  status: string;
}

const h = vi.hoisted(() => {
  const store: { devices: Dev[]; nextId: number } = { devices: [], nextId: 1 };
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  // A single-holder mutex standing in for the tenants-row FOR UPDATE lock.
  let chain: Promise<void> = Promise.resolve();
  const lockQueries: unknown[][] = [];
  return {
    store,
    tick,
    lockQueries,
    runInTransaction: vi.fn(
      async (
        _db: unknown,
        op: (conn: { query: (...a: unknown[]) => Promise<void> }) => unknown,
      ) => {
        let release!: () => void;
        const prev = chain;
        chain = new Promise<void>((r) => (release = r));
        await prev;
        try {
          // `__tx` marks the transaction's connection so tests can prove the
          // checks and the insert ran on it (not on fresh pool connections).
          return await op({
            __tx: true,
            query: async (...a: unknown[]) => {
              lockQueries.push(a);
            },
          } as never);
        } finally {
          release();
        }
      },
    ),
    /** The client each DeviceRepository.create ran on (undefined = the pool). */
    createClients: [] as unknown[],
    repoCreate: vi.fn(async (d: Record<string, unknown>) => {
      await tick();
      const id = store.nextId++;
      store.devices.push({
        id,
        tenant_id: (d['tenantId'] as number) ?? null,
        organization_id: d['organizationId'] as number,
        device_code: d['deviceCode'] as string,
        vendor: d['vendor'] as string,
        model: (d['model'] as string) ?? null,
        status: (d['status'] as string) ?? 'ONLINE',
      });
      return id;
    }),
    repoUpdate: vi.fn(async (id: number, d: Record<string, unknown>) => {
      const dev = store.devices.find((x) => x.id === id);
      if (!dev) return;
      if (d['vendor'] !== undefined) dev.vendor = d['vendor'] as string;
      if (d['model'] !== undefined) dev.model = d['model'] as string;
      if (d['status'] !== undefined) dev.status = d['status'] as string;
    }),
    repoDelete: vi.fn(async (id: number) => {
      store.devices = store.devices.filter((x) => x.id !== id);
    }),
  };
});

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  runInTransaction: h.runInTransaction,
  bindToConnection: (conn: unknown) => conn,
  DeviceRepository: class {
    constructor(private readonly client?: { __tx?: boolean }) {}
    findById = async (id: number) => h.store.devices.find((d) => d.id === id) ?? null;
    findAll = async () => h.store.devices;
    findByOrgAndCode = async (org: number, code: string) =>
      h.store.devices.find((d) => d.organization_id === org && d.device_code === code) ?? null;
    create = (d: Record<string, unknown>) => {
      h.createClients.push(this.client);
      return h.repoCreate(d);
    };
    update = h.repoUpdate;
    delete = h.repoDelete;
  },
  OrganizationRepository: class {
    findById = async (id: number) => ({ id, tenant_id: id === 10 ? 100 : 200 });
    findByCode = async () => null;
  },
}));
vi.mock('@attendance/adapter-hikvision', () => ({ HikvisionDeviceAdapter: class {} }));
vi.mock('@attendance/adapter-zkteco', () => ({ ZKTecoDeviceAdapter: class {} }));
vi.mock('@attendance/adapter-anviz', () => ({ AnvizDeviceAdapter: class {} }));
vi.mock('@attendance/adapter-suprema', () => ({ SupremaDeviceAdapter: class {} }));
vi.mock('@attendance/contracts', () => ({
  DeviceStatus: { ONLINE: 'ONLINE', OFFLINE: 'OFFLINE' },
}));

const { DevicesService } = await import('../modules/devices/devices.service.js');
const { SUBSCRIPTION_OVERRIDE_ACTION } = await import('../modules/entitlements/override-audit.js');

/** A fake plan: limits are data, not code. */
const plan = {
  hasSubscription: true,
  active: true,
  maxDevices: 2 as number | null,
  allowedVendors: ['HIKVISION'] as string[] | null,
  deviceModelLimit: 1 as number | null,
};

const expired = () =>
  plan.hasSubscription && !plan.active
    ? { message: 'expired', error: 'SUBSCRIPTION_EXPIRED', planCode: 'FREE' }
    : null;

const entitlements = {
  activeViolation: vi.fn(async () => expired()),
  deviceAddViolation: vi.fn(async (tenantId: number) => {
    if (!plan.hasSubscription) return null;
    const e = expired();
    if (e) return e;
    await h.tick(); // the count query — a yield point a race would exploit
    const used = h.store.devices.filter((d) => d.tenant_id === tenantId).length;
    if (plan.maxDevices != null && used >= plan.maxDevices) {
      return {
        message: 'limit',
        error: 'DEVICE_LIMIT_REACHED',
        details: { resource: 'devices', used, limit: plan.maxDevices },
        planCode: 'FREE',
      };
    }
    return null;
  }),
  deviceModelViolation: vi.fn(
    async (tenantId: number, vendor: string, model?: string | null, excludeId?: number) => {
      if (!plan.hasSubscription) return null;
      const e = expired();
      if (e) return e;
      if (plan.allowedVendors && !plan.allowedVendors.includes(vendor.toUpperCase())) {
        return { message: 'vendor', error: 'VENDOR_NOT_ALLOWED', planCode: 'FREE' };
      }
      if (plan.deviceModelLimit != null) {
        const keys = new Set(
          h.store.devices
            .filter((d) => d.tenant_id === tenantId && d.id !== excludeId)
            .map((d) => `${d.vendor}:${d.model ?? ''}`),
        );
        if (
          !keys.has(`${vendor.toUpperCase()}:${model ?? ''}`) &&
          keys.size >= plan.deviceModelLimit
        ) {
          return { message: 'model', error: 'DEVICE_MODEL_LIMIT_REACHED', planCode: 'FREE' };
        }
      }
      return null;
    },
  ),
};

/* eslint-disable @typescript-eslint/no-explicit-any */
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const audit = { record: vi.fn() };
const svc = () =>
  new DevicesService({ query: vi.fn() } as any, logger, entitlements as any, audit as any);
const dto = (o: Record<string, unknown> = {}) =>
  ({
    deviceCode: `D-${Math.random()}`,
    name: 'T',
    vendor: 'HIKVISION',
    model: 'DS-K1',
    host: '10.0.0.1',
    ...o,
  }) as any;
/* eslint-enable @typescript-eslint/no-explicit-any */

const TENANT = { userId: 1, organizationId: 10, tenantId: 100, scope: 'TENANT' as const };
const ADMIN_IN_WS = {
  userId: 9,
  organizationId: 10,
  tenantId: 1,
  scope: 'PLATFORM' as const,
  workspaceTenantId: 100,
};
const ADMIN_UNCONFINED = { userId: 9, organizationId: 10, tenantId: 1, scope: 'PLATFORM' as const };

const seed = (o: Partial<Dev> = {}): Dev => {
  const d: Dev = {
    id: h.store.nextId++,
    tenant_id: 100,
    organization_id: 10,
    device_code: `S-${h.store.nextId}`,
    vendor: 'HIKVISION',
    model: 'DS-K1',
    status: 'ONLINE',
    ...o,
  };
  h.store.devices.push(d);
  return d;
};

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'OK';
  } catch (e) {
    expect(e).toBeInstanceOf(ForbiddenException);
    return ((e as ForbiddenException).getResponse() as { error: string }).error;
  }
};

beforeEach(() => {
  vi.clearAllMocks();
  h.store.devices = [];
  h.store.nextId = 1;
  h.lockQueries.length = 0;
  h.createClients.length = 0;
  Object.assign(plan, {
    hasSubscription: true,
    active: true,
    maxDevices: 2,
    allowedVendors: ['HIKVISION'],
    deviceModelLimit: 1,
  });
});

describe('create', () => {
  it('registers within plan, under the per-tenant lock', async () => {
    await expect(code(svc().create(dto(), TENANT))).resolves.toBe('OK');
    expect(h.lockQueries[0]![0]).toMatch(/FROM tenants WHERE id = \? FOR UPDATE/);
    expect(h.lockQueries[0]![1]).toEqual([100]);
  });

  it('checks and insert run on the locked transaction connection (no extra pool connections)', async () => {
    await expect(code(svc().create(dto(), TENANT))).resolves.toBe('OK');
    const isTx = (c: unknown) => (c as { __tx?: boolean } | undefined)?.__tx === true;
    expect(isTx(entitlements.deviceAddViolation.mock.calls[0]![1])).toBe(true);
    expect(isTx((entitlements.deviceModelViolation.mock.calls[0] as unknown[])[4])).toBe(true);
    expect(h.createClients).toHaveLength(1);
    expect(isTx(h.createClients[0])).toBe(true);
  });

  it('an unconfined create (no lock) inserts through the pool repository', async () => {
    await expect(code(svc().create(dto(), ADMIN_UNCONFINED))).resolves.toBe('OK');
    expect(h.createClients[0]).not.toEqual(expect.objectContaining({ __tx: true }));
  });

  it('blocks at the device cap', async () => {
    seed();
    seed();
    await expect(code(svc().create(dto(), TENANT))).resolves.toBe('DEVICE_LIMIT_REACHED');
    expect(h.repoCreate).not.toHaveBeenCalled();
  });

  it('blocks a vendor outside the allow-list and a new model past the cap', async () => {
    await expect(code(svc().create(dto({ vendor: 'zkteco' }), TENANT))).resolves.toBe(
      'VENDOR_NOT_ALLOWED',
    );
    seed({ model: 'DS-K1' });
    await expect(code(svc().create(dto({ model: 'DS-K2' }), TENANT))).resolves.toBe(
      'DEVICE_MODEL_LIMIT_REACHED',
    );
  });

  it('parallel registrations cannot overshoot the cap (lock serialises count→insert)', async () => {
    plan.maxDevices = 1;
    const results = await Promise.all([
      code(svc().create(dto(), TENANT)),
      code(svc().create(dto(), TENANT)),
      code(svc().create(dto(), TENANT)),
    ]);
    expect(results.filter((r) => r === 'OK')).toHaveLength(1);
    expect(results.filter((r) => r === 'DEVICE_LIMIT_REACHED')).toHaveLength(2);
    expect(h.store.devices).toHaveLength(1);
  });

  it('the device-code upsert path is enforced too (vendor change via re-register)', async () => {
    const d = seed({ device_code: 'DUP' });
    await expect(
      code(svc().create(dto({ deviceCode: 'DUP', vendor: 'SUPREMA' }), TENANT)),
    ).resolves.toBe('VENDOR_NOT_ALLOWED');
    expect(h.store.devices.find((x) => x.id === d.id)!.vendor).toBe('HIKVISION');
  });

  it('grandfathered tenant (no subscription) is not limited', async () => {
    plan.hasSubscription = false;
    seed();
    seed();
    await expect(code(svc().create(dto({ vendor: 'ANVIZ' }), TENANT))).resolves.toBe('OK');
  });
});

describe('update — vendor/model bypass closed', () => {
  it('editing to a disallowed vendor is blocked', async () => {
    const d = seed();
    await expect(code(svc().update(d.id, dto({ vendor: 'ZKTECO' }), TENANT))).resolves.toBe(
      'VENDOR_NOT_ALLOWED',
    );
    expect(h.repoUpdate).not.toHaveBeenCalled();
  });

  it('editing to a new model past the model cap is blocked', async () => {
    seed({ model: 'DS-K1' });
    const d = seed({ model: 'DS-K1' });
    await expect(code(svc().update(d.id, { model: 'DS-K9' } as never, TENANT))).resolves.toBe(
      'DEVICE_MODEL_LIMIT_REACHED',
    );
  });

  it('changing the only device’s model is allowed (it is excluded from the count)', async () => {
    const d = seed({ model: 'DS-K1' });
    await expect(code(svc().update(d.id, { model: 'DS-K9' } as never, TENANT))).resolves.toBe('OK');
  });

  it('non-model edits do not re-run the model check (over-cap devices keep working)', async () => {
    plan.allowedVendors = ['SUPREMA']; // downgraded after registration
    const d = seed({ vendor: 'HIKVISION' });
    await expect(code(svc().update(d.id, { name: 'renamed' } as never, TENANT))).resolves.toBe(
      'OK',
    );
    expect(entitlements.deviceModelViolation).not.toHaveBeenCalled();
  });
});

describe('expired subscription', () => {
  beforeEach(() => {
    plan.active = false;
  });

  it('blocks create, edit, delete and Start', async () => {
    const d = seed({ status: 'STOPPED' });
    expect(await code(svc().create(dto(), TENANT))).toBe('SUBSCRIPTION_EXPIRED');
    expect(await code(svc().update(d.id, { name: 'x' } as never, TENANT))).toBe(
      'SUBSCRIPTION_EXPIRED',
    );
    expect(await code(svc().update(d.id, { status: 'ONLINE' } as never, TENANT))).toBe(
      'SUBSCRIPTION_EXPIRED',
    );
    expect(await code(svc().delete(d.id, TENANT))).toBe('SUBSCRIPTION_EXPIRED');
    expect(h.store.devices).toHaveLength(1);
  });

  it('allows Stop (status → STOPPED only)', async () => {
    const d = seed();
    expect(await code(svc().update(d.id, { status: 'STOPPED' } as never, TENANT))).toBe('OK');
    expect(h.store.devices[0]!.status).toBe('STOPPED');
  });

  it('a stop combined with other edits is still blocked', async () => {
    const d = seed();
    expect(await code(svc().update(d.id, { status: 'STOPPED', name: 'x' } as never, TENANT))).toBe(
      'SUBSCRIPTION_EXPIRED',
    );
  });
});

describe('platform admin', () => {
  it('in a workspace: allowed past the cap, audited as SUBSCRIPTION_OVERRIDE', async () => {
    seed();
    seed();
    await expect(code(svc().create(dto(), ADMIN_IN_WS))).resolves.toBe('OK');
    expect(audit.record).toHaveBeenCalledTimes(1);
    const entry = audit.record.mock.calls[0]![0];
    expect(entry).toMatchObject({
      action: SUBSCRIPTION_OVERRIDE_ACTION,
      tenantId: 100,
      actorId: '9',
      resourceType: 'limit',
      resourceId: 'devices.create',
    });
    expect(entry.afterState).toMatchObject({ reason: 'DEVICE_LIMIT_REACHED', used: 2, limit: 2 });
  });

  it('in a workspace on an expired plan: audits once, not once per check', async () => {
    plan.active = false;
    await expect(code(svc().create(dto(), ADMIN_IN_WS))).resolves.toBe('OK');
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it('in a workspace within plan: no audit row', async () => {
    await expect(code(svc().create(dto(), ADMIN_IN_WS))).resolves.toBe('OK');
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('unconfined (no workspace): no checks, no audit (unchanged behaviour)', async () => {
    seed();
    seed();
    await expect(code(svc().create(dto(), ADMIN_UNCONFINED))).resolves.toBe('OK');
    expect(entitlements.deviceAddViolation).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});
