/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for DashboardService (Phase 4): platform sees an aggregate; a
 * tenant sees only its own scoped KPIs + entitlements + warnings.
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn(), resolve: vi.fn(), usage: vi.fn(), fuse: vi.fn() }));
vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));
const { DashboardService } = await import('../modules/dashboard/dashboard.service.js');

const db = { query: h.dbQuery } as any;
const entitlements = {
  resolve: h.resolve,
  usage: h.usage,
  featureUsageCounts: h.fuse,
} as any;

const base = {
  email: 'a@b.c',
  fullName: 'A',
  status: 'ACTIVE',
  mustChangePassword: false,
  roles: [],
  permissions: [],
  organizationId: 1,
};
const PLATFORM = { ...base, id: 1, tenantId: 1, scope: 'PLATFORM' as const };
const TENANT = { ...base, id: 2, tenantId: 100, scope: 'TENANT' as const };

beforeEach(() => vi.clearAllMocks());

describe('DashboardService', () => {
  it('platform scope returns an aggregate', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM tenants WHERE status/i.test(sql)) return [{ n: 3 }];
      if (/FROM tenants/i.test(sql)) return [{ n: 5 }];
      if (/delivery_attempts/i.test(sql)) return [{ total: 10, success: 9 }];
      return [{ n: 42 }];
    });
    const s = (await new DashboardService(db, entitlements).summary(PLATFORM as any)) as any;
    expect(s.scope).toBe('PLATFORM');
    expect(s.kpis.tenants).toBe(5);
    expect(s.kpis.activeTenants).toBe(3);
    expect(s.kpis.deliveries24h).toBe(10);
  });

  it('tenant scope returns scoped KPIs + entitlements + a near-limit warning', async () => {
    h.resolve.mockResolvedValue({
      hasSubscription: true,
      planCode: 'FREE',
      status: 'ACTIVE',
      active: true,
      maxUsers: 3,
      maxDevices: 2,
      deviceModelLimit: 1,
      allowedVendors: null,
      features: {},
      currentPeriodEnd: null,
    });
    h.usage.mockResolvedValue({ users: 3, devices: 1, deviceModels: 1, punchLogs: 7 });
    h.fuse.mockResolvedValue({ manual_sync: 4 });
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/delivery_attempts/i.test(sql)) return [{ total: 2, success: 2 }];
      return [{ n: 1 }];
    });
    const s = (await new DashboardService(db, entitlements).summary(TENANT as any)) as any;
    expect(s.scope).toBe('TENANT');
    expect(s.kpis.users).toBe(3);
    expect(s.featureUsage.manual_sync).toBe(4);
    // users 3/3 = 100% → near-limit warning present.
    expect(s.warnings.some((w: string) => /users/i.test(w))).toBe(true);
    expect(s.remaining.users).toBe(0);
    expect(s.remaining.devices).toBe(1);
  });

  it('platform summary never calls tenant entitlement resolution', async () => {
    h.dbQuery.mockResolvedValue([{ n: 0, total: 0, success: 0 }]);
    await new DashboardService(db, entitlements).summary(PLATFORM as any);
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it('a platform admin confined to a workspace sees THAT workspace, not the platform aggregate', async () => {
    const PLATFORM_IN_WS = { ...PLATFORM, workspaceTenantId: 11 } as any;
    h.resolve.mockResolvedValue({
      hasSubscription: false,
      active: true,
      maxUsers: null,
      maxDevices: null,
      deviceModelLimit: null,
      currentPeriodEnd: null,
    });
    h.usage.mockResolvedValue({ users: 0, devices: 0, deviceModels: 0, punchLogs: 0 });
    h.fuse.mockResolvedValue({});
    h.dbQuery.mockImplementation(async (sql: string) =>
      /delivery_attempts/i.test(sql) ? [{ total: 0, success: 0 }] : [{ n: 0 }],
    );
    const s = (await new DashboardService(db, entitlements).summary(PLATFORM_IN_WS)) as any;
    expect(s.scope).toBe('TENANT'); // confined → tenant summary, not platform
    expect(h.resolve).toHaveBeenCalledWith(11); // the workspace tenant
    // The platform-aggregate query (COUNT all tenants) must not run.
    expect(h.dbQuery.mock.calls.some((c) => /FROM tenants(?! WHERE)/i.test(String(c[0])))).toBe(
      false,
    );
  });
});
