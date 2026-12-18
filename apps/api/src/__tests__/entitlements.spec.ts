/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenException } from '@nestjs/common';

/**
 * Unit tests for EntitlementsService (Phase 3). DB mocked. Core guarantees:
 * no subscription = unlimited (grandfather), plan limits/features enforced,
 * overrides win, and expired-past-grace blocks writes.
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn() }));
vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));
const { EntitlementsService } = await import('../modules/entitlements/entitlements.service.js');
const db = { query: h.dbQuery } as any;

const future = new Date(Date.now() + 30 * 86400000);
const past = new Date(Date.now() - 86400000);

/** Build a db.query mock from a subscription row, feature rows and counts. */
function mockDb(opts: {
  sub?: any;
  features?: Array<{ feature_code: string; enabled: number }>;
  devices?: number;
  users?: number;
  models?: string[];
}) {
  h.dbQuery.mockImplementation(async (sql: string) => {
    if (/FROM tenants t[\s\S]*LEFT JOIN subscriptions s[\s\S]*LEFT JOIN plans/i.test(sql))
      return opts.sub ? [opts.sub] : [];
    if (/FROM plan_features WHERE plan_id/i.test(sql)) return opts.features ?? [];
    if (/COUNT\(\*\) AS n FROM devices/i.test(sql)) return [{ n: opts.devices ?? 0 }];
    if (/FROM users u JOIN organizations/i.test(sql)) return [{ n: opts.users ?? 0 }];
    if (/COUNT\(DISTINCT CONCAT/i.test(sql) && /AS n/i.test(sql))
      return [{ n: (opts.models ?? []).length }];
    if (/SELECT DISTINCT CONCAT/i.test(sql)) return (opts.models ?? []).map((k) => ({ k }));
    return [];
  });
}

beforeEach(() => vi.clearAllMocks());

describe('resolve', () => {
  it('no subscription → unlimited + all features + active', async () => {
    mockDb({ sub: undefined });
    const e = await new EntitlementsService(db).resolve(5);
    expect(e.hasSubscription).toBe(false);
    expect(e.maxDevices).toBeNull();
    expect(e.features.webhooks).toBe(true);
    expect(e.active).toBe(true);
  });

  it('applies plan limits + features; overrides win', async () => {
    mockDb({
      sub: {
        plan_id: 2,
        plan_code: 'PRO',
        plan_name: 'Pro',
        status: 'ACTIVE',
        current_period_end: future,
        p_max_users: 25,
        p_max_devices: 50,
        p_model_limit: 3,
        override_max_devices: 10,
        override_features: JSON.stringify({ webhooks: false }),
      },
      features: [
        { feature_code: 'webhooks', enabled: 1 },
        { feature_code: 'manual_sync', enabled: 1 },
      ],
    });
    const e = await new EntitlementsService(db).resolve(5);
    expect(e.maxDevices).toBe(10); // override beats plan's 50
    expect(e.maxUsers).toBe(25);
    expect(e.features.manual_sync).toBe(true);
    expect(e.features.webhooks).toBe(false); // override disabled it
    expect(e.active).toBe(true);
  });

  it('a retired feature (manual_webhook_delivery) is never resolved, even if its plan row is on', async () => {
    mockDb({
      sub: {
        plan_id: 3,
        status: 'ACTIVE',
        current_period_end: future,
        override_features: JSON.stringify({ manual_webhook_delivery: true }),
      },
      features: [
        { feature_code: 'manual_webhook_delivery', enabled: 1 },
        { feature_code: 'punch_log_recovery', enabled: 1 },
      ],
    });
    const e = await new EntitlementsService(db).resolve(5);
    expect(e.features).not.toHaveProperty('manual_webhook_delivery');
    expect(e.features.punch_log_recovery).toBe(true);
  });

  it('a grandfathered tenant gets every OFFERED feature, not retired ones', async () => {
    mockDb({ sub: undefined });
    const e = await new EntitlementsService(db).resolve(5);
    expect(e.features).not.toHaveProperty('manual_webhook_delivery');
  });

  it('expired past grace → active false', async () => {
    mockDb({ sub: { plan_id: 1, status: 'ACTIVE', current_period_end: past } });
    const e = await new EntitlementsService(db).resolve(5);
    expect(e.active).toBe(false);
  });
});

describe('assertions', () => {
  it('assertCanAddDevice blocks at the limit, allows under it', async () => {
    mockDb({
      sub: { plan_id: 1, status: 'ACTIVE', current_period_end: future, p_max_devices: 2 },
      devices: 2,
    });
    await expect(new EntitlementsService(db).assertCanAddDevice(5)).rejects.toThrow(
      ForbiddenException,
    );

    mockDb({
      sub: { plan_id: 1, status: 'ACTIVE', current_period_end: future, p_max_devices: 2 },
      devices: 1,
    });
    await expect(new EntitlementsService(db).assertCanAddDevice(5)).resolves.toBeUndefined();
  });

  it('no subscription never blocks (grandfather)', async () => {
    mockDb({ sub: undefined, devices: 999 });
    await expect(new EntitlementsService(db).assertCanAddDevice(5)).resolves.toBeUndefined();
    await expect(new EntitlementsService(db).assertFeature(5, 'webhooks')).resolves.toBeUndefined();
  });

  it('assertFeature blocks a disabled feature', async () => {
    mockDb({
      sub: { plan_id: 1, status: 'ACTIVE', current_period_end: future },
      features: [{ feature_code: 'webhooks', enabled: 0 }],
    });
    await expect(new EntitlementsService(db).assertFeature(5, 'webhooks')).rejects.toThrow(
      /does not include/i,
    );
  });

  it('assertDeviceModelAllowed enforces vendor allowlist + model count', async () => {
    // Vendor not allowed.
    mockDb({ sub: { plan_id: 1, status: 'ACTIVE', current_period_end: future } });
    h.dbQuery.mockImplementationOnce(async () => [
      {
        plan_id: 1,
        status: 'ACTIVE',
        current_period_end: future,
        override_allowed_vendors: JSON.stringify(['HIKVISION']),
      },
    ]);
    await expect(
      new EntitlementsService(db).assertDeviceModelAllowed(5, 'SUPREMA', 'X'),
    ).rejects.toThrow(/does not allow/i);

    // Model-count limit reached with a NEW model.
    mockDb({
      sub: { plan_id: 1, status: 'ACTIVE', current_period_end: future, p_model_limit: 1 },
      models: ['HIKVISION:A'],
    });
    await expect(
      new EntitlementsService(db).assertDeviceModelAllowed(5, 'SUPREMA', 'B'),
    ).rejects.toThrow(/Device-model limit/i);
  });

  it('expired subscription blocks writes', async () => {
    mockDb({ sub: { plan_id: 1, status: 'ACTIVE', current_period_end: past } });
    await expect(new EntitlementsService(db).assertActive(5)).rejects.toThrow(/expired/i);
  });
});

describe('entitlement 403s carry a machine-readable code', () => {
  /** Resolve the `error` code off a thrown ForbiddenException's response body. */
  const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => {
    try {
      await p;
    } catch (err) {
      const res = (err as ForbiddenException).getResponse();
      return typeof res === 'object' ? (res as any).error : undefined;
    }
    throw new Error('expected the promise to reject');
  };

  it('SUBSCRIPTION_EXPIRED when past grace', async () => {
    mockDb({ sub: { plan_id: 1, status: 'ACTIVE', current_period_end: past } });
    expect(await codeOf(new EntitlementsService(db).assertActive(5))).toBe('SUBSCRIPTION_EXPIRED');
  });

  it('FEATURE_NOT_IN_PLAN when the feature is disabled', async () => {
    mockDb({
      sub: { plan_id: 1, status: 'ACTIVE', current_period_end: future },
      features: [{ feature_code: 'webhooks', enabled: 0 }],
    });
    expect(await codeOf(new EntitlementsService(db).assertFeature(5, 'webhooks'))).toBe(
      'FEATURE_NOT_IN_PLAN',
    );
  });

  it('USER_LIMIT_REACHED at the user cap', async () => {
    mockDb({
      sub: { plan_id: 1, status: 'ACTIVE', current_period_end: future, p_max_users: 2 },
      users: 2,
    });
    expect(await codeOf(new EntitlementsService(db).assertCanAddUser(5))).toBe(
      'USER_LIMIT_REACHED',
    );
  });

  it('user seat count excludes platform-admin (SUPER_ADMIN) accounts', async () => {
    mockDb({ users: 1 });
    await new EntitlementsService(db).usage(5);
    const sql = h.dbQuery.mock.calls
      .map((c) => String(c[0]))
      .find((s) => /FROM users u JOIN organizations/i.test(s))!;
    expect(sql).toMatch(/NOT EXISTS/i);
    expect(sql).toMatch(/r\.code = 'SUPER_ADMIN'/);
  });

  it('DEVICE_LIMIT_REACHED at the device cap', async () => {
    mockDb({
      sub: { plan_id: 1, status: 'ACTIVE', current_period_end: future, p_max_devices: 2 },
      devices: 2,
    });
    expect(await codeOf(new EntitlementsService(db).assertCanAddDevice(5))).toBe(
      'DEVICE_LIMIT_REACHED',
    );
  });

  it('VENDOR_NOT_ALLOWED and DEVICE_MODEL_LIMIT_REACHED for device models', async () => {
    mockDb({ sub: { plan_id: 1, status: 'ACTIVE', current_period_end: future } });
    h.dbQuery.mockImplementationOnce(async () => [
      {
        plan_id: 1,
        status: 'ACTIVE',
        current_period_end: future,
        override_allowed_vendors: JSON.stringify(['HIKVISION']),
      },
    ]);
    expect(
      await codeOf(new EntitlementsService(db).assertDeviceModelAllowed(5, 'SUPREMA', 'X')),
    ).toBe('VENDOR_NOT_ALLOWED');

    mockDb({
      sub: { plan_id: 1, status: 'ACTIVE', current_period_end: future, p_model_limit: 1 },
      models: ['HIKVISION:A'],
    });
    expect(
      await codeOf(new EntitlementsService(db).assertDeviceModelAllowed(5, 'SUPREMA', 'B')),
    ).toBe('DEVICE_MODEL_LIMIT_REACHED');
  });
});

describe('platform suspension (WORKSPACE_SUSPENDED)', () => {
  it('an active tenant with no subscription row (LEFT JOIN nulls) is grandfathered', async () => {
    mockDb({ sub: { tenant_status: 'ACTIVE', status: null, plan_id: null } });
    const e = await new EntitlementsService(db).resolve(5);
    expect(e).toMatchObject({ hasSubscription: false, active: true, suspended: false });
    expect(await new EntitlementsService(db).activeViolation(5)).toBeNull();
  });

  it('a suspended grandfathered tenant is still write-locked', async () => {
    mockDb({ sub: { tenant_status: 'SUSPENDED', status: null, plan_id: null } });
    const svc = new EntitlementsService(db);
    const e = await svc.resolve(5);
    expect(e).toMatchObject({ hasSubscription: false, suspended: true, tenantStatus: 'SUSPENDED' });
    expect((await svc.activeViolation(5))?.error).toBe('WORKSPACE_SUSPENDED');
    expect((await svc.userAddViolation(5))?.error).toBe('WORKSPACE_SUSPENDED');
    expect((await svc.deviceAddViolation(5))?.error).toBe('WORKSPACE_SUSPENDED');
  });

  it('suspension outranks a healthy subscription (and expiry)', async () => {
    mockDb({
      sub: {
        tenant_status: 'ARCHIVED',
        plan_id: 1,
        status: 'ACTIVE',
        plan_code: 'PRO',
        current_period_end: past,
      },
      features: [{ feature_code: 'export', enabled: 1 }],
    });
    const svc = new EntitlementsService(db);
    const v = await svc.featureViolation(5, 'export');
    expect(v).toMatchObject({ error: 'WORKSPACE_SUSPENDED', planCode: 'PRO' });
    expect(v?.message).toMatch(/suspended/i);
  });

  it('reactivation (ACTIVE) lifts the lock with no other change', async () => {
    mockDb({
      sub: { tenant_status: 'ACTIVE', plan_id: 1, status: 'ACTIVE', current_period_end: future },
    });
    expect(await new EntitlementsService(db).activeViolation(5)).toBeNull();
  });

  it('FeatureGuard blocks a suspended tenant even without a plan', async () => {
    const { FeatureGuard } = await import('../modules/entitlements/feature.guard.js');
    mockDb({ sub: { tenant_status: 'SUSPENDED', status: null, plan_id: null } });
    const guard = new FeatureGuard(
      { getAllAndOverride: () => 'export' } as any,
      new EntitlementsService(db),
    );
    const ctx = {
      getHandler: () => null,
      getClass: () => null,
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: 1, tenantId: 5, scope: 'TENANT' } }),
      }),
    } as any;
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'WORKSPACE_SUSPENDED' }),
    });
  });
});
