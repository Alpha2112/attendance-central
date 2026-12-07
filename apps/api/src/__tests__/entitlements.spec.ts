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
    if (/FROM subscriptions s LEFT JOIN plans/i.test(sql)) return opts.sub ? [opts.sub] : [];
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
