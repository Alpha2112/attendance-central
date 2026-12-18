/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * FeatureGuard: tenant enforcement + the audited platform-admin override.
 * A platform admin may act past a tenant's plan (support), but every real
 * override (feature missing / subscription expired on the workspace tenant)
 * must land in the audit log — never a silent bypass.
 */
vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));

const { FeatureGuard, SUBSCRIPTION_OVERRIDE_ACTION } =
  await import('../modules/entitlements/feature.guard.js');

const future = new Date(Date.now() + 30 * 86400000).toISOString();

const ent = (over: Partial<Record<string, any>> = {}) => ({
  hasSubscription: true,
  active: true,
  planCode: 'FREE',
  features: { manual_sync: false },
  ...over,
  currentPeriodEnd: future,
});

const entitlements = { resolve: vi.fn(), recordFeatureUse: vi.fn() };
const audit = { record: vi.fn() };
const reflector = { getAllAndOverride: vi.fn().mockReturnValue('manual_sync') };

const ctx = (user: any) =>
  ({
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({
      getRequest: () => ({
        user,
        method: 'POST',
        url: '/api/v1/punches/sync/fetch',
        ip: '127.0.0.1',
        headers: { 'user-agent': 'vitest' },
      }),
    }),
  }) as any;

const guard = () => new FeatureGuard(reflector as any, entitlements as any, audit as any);

const TENANT_USER = { id: 5, email: 't@x', scope: 'TENANT', tenantId: 11, roles: ['TENANT_ADMIN'] };
const ADMIN_IN_WS = {
  id: 1,
  email: 'admin@x',
  fullName: 'Super Admin',
  scope: 'PLATFORM',
  tenantId: 3,
  workspaceTenantId: 11,
  roles: ['SUPER_ADMIN'],
};
const ADMIN_GLOBAL = { ...ADMIN_IN_WS, workspaceTenantId: null };

beforeEach(() => {
  vi.clearAllMocks();
  reflector.getAllAndOverride.mockReturnValue('manual_sync');
});

describe('FeatureGuard — tenants', () => {
  it('403 FEATURE_NOT_IN_PLAN when the plan lacks the feature', async () => {
    entitlements.resolve.mockResolvedValue(ent());
    await expect(guard().canActivate(ctx(TENANT_USER))).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'FEATURE_NOT_IN_PLAN' }),
    });
  });

  it('403 SUBSCRIPTION_EXPIRED when past grace', async () => {
    entitlements.resolve.mockResolvedValue(ent({ active: false, features: { manual_sync: true } }));
    await expect(guard().canActivate(ctx(TENANT_USER))).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'SUBSCRIPTION_EXPIRED' }),
    });
  });

  it('allows an in-plan feature', async () => {
    entitlements.resolve.mockResolvedValue(ent({ features: { manual_sync: true } }));
    await expect(guard().canActivate(ctx(TENANT_USER))).resolves.toBe(true);
  });
});

describe('FeatureGuard — audited platform override', () => {
  it('allows + audits when the workspace tenant lacks the feature', async () => {
    entitlements.resolve.mockResolvedValue(ent());
    await expect(guard().canActivate(ctx(ADMIN_IN_WS))).resolves.toBe(true);

    expect(entitlements.resolve).toHaveBeenCalledWith(11);
    expect(audit.record).toHaveBeenCalledTimes(1);
    const entry = audit.record.mock.calls[0]![0];
    expect(entry).toMatchObject({
      action: SUBSCRIPTION_OVERRIDE_ACTION,
      tenantId: 11,
      actorId: '1',
      resourceId: 'manual_sync',
      status: 'WARNING',
    });
    expect(entry.afterState).toMatchObject({
      feature: 'manual_sync',
      reason: 'FEATURE_NOT_IN_PLAN',
      route: 'POST /api/v1/punches/sync/fetch',
    });
  });

  it('audits SUBSCRIPTION_EXPIRED overrides too', async () => {
    entitlements.resolve.mockResolvedValue(ent({ active: false, features: { manual_sync: true } }));
    await guard().canActivate(ctx(ADMIN_IN_WS));
    expect(audit.record.mock.calls[0]![0].afterState.reason).toBe('SUBSCRIPTION_EXPIRED');
  });

  it('does NOT audit when the tenant could use the feature itself', async () => {
    entitlements.resolve.mockResolvedValue(ent({ features: { manual_sync: true } }));
    await expect(guard().canActivate(ctx(ADMIN_IN_WS))).resolves.toBe(true);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('does NOT audit a grandfathered (no-plan) tenant', async () => {
    entitlements.resolve.mockResolvedValue(ent({ hasSubscription: false }));
    await guard().canActivate(ctx(ADMIN_IN_WS));
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('unconfined platform calls (no workspace) are allowed without lookup or audit', async () => {
    await expect(guard().canActivate(ctx(ADMIN_GLOBAL))).resolves.toBe(true);
    expect(entitlements.resolve).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('never blocks the admin if the entitlement lookup fails', async () => {
    entitlements.resolve.mockRejectedValue(new Error('db down'));
    await expect(guard().canActivate(ctx(ADMIN_IN_WS))).resolves.toBe(true);
  });

  it('platform usage is not counted as tenant feature usage', async () => {
    entitlements.resolve.mockResolvedValue(ent());
    await guard().canActivate(ctx(ADMIN_IN_WS));
    expect(entitlements.recordFeatureUse).not.toHaveBeenCalled();
  });
});
