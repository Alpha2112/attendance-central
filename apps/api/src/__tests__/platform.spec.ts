/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';

/**
 * Unit tests for Phase 6 Super-Admin Platform: platform-scope gating, analytics
 * aggregation + rollup upsert, settings read/write + validation, cross-tenant
 * audit delegation, impersonation lifecycle, and — most importantly — the
 * read-only impersonation guard that blocks every write. DB mocked.
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn(), auditRecord: vi.fn(), auditQuery: vi.fn(), auditFacets: vi.fn() }));
vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));

const { PlatformService } = await import('../modules/platform/platform.service.js');
const { ImpersonationReadOnlyGuard } = await import('../modules/auth/impersonation.guard.js');

const db = { query: h.dbQuery } as any;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
const audit = { record: h.auditRecord, query: h.auditQuery, facets: h.auditFacets } as any;

const base = {
  email: 'a@b.c', fullName: 'Admin', status: 'ACTIVE', mustChangePassword: false,
  roles: ['SUPER_ADMIN'], permissions: [], organizationId: 1,
};
const PLATFORM = { ...base, id: 1, tenantId: 1, scope: 'PLATFORM' as const, impersonation: null };
const TENANT = { ...base, id: 2, tenantId: 100, scope: 'TENANT' as const, roles: ['TENANT_ADMIN'] };
const IMPERSONATING = {
  ...PLATFORM, scope: 'TENANT' as const, tenantId: 100,
  impersonation: { sessionId: 7, tenantId: 100, tenantName: 'Acme', adminUserId: 1, expiresAt: '2099-01-01T00:00:00Z' },
};

beforeEach(() => vi.clearAllMocks());

function svc() {
  return new PlatformService(db, logger, audit);
}

describe('PlatformService — platform-scope gating', () => {
  it('analytics/health/settings/audit all deny a TENANT caller', async () => {
    const s = svc();
    await expect(s.analytics(TENANT as any, {})).rejects.toThrow(ForbiddenException);
    await expect(s.health(TENANT as any)).rejects.toThrow(ForbiddenException);
    await expect(s.getSettings(TENANT as any)).rejects.toThrow(ForbiddenException);
    await expect(s.auditLog(TENANT as any, {})).rejects.toThrow(ForbiddenException);
    await expect(s.updateSettings(TENANT as any, { default_trial_days: 7 })).rejects.toThrow(
      ForbiddenException,
    );
  });
});

describe('PlatformService — analytics', () => {
  it('aggregates snapshot + series and upserts the daily rollup', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM tenants') && sql.includes('BETWEEN')) return Promise.resolve([{ d: '2026-12-01', n: 2 }]);
      if (sql.includes('FROM payments')) return Promise.resolve([{ d: '2026-12-01', rev: 100, cnt: 1 }]);
      if (sql.includes('FROM subscriptions') && sql.includes('created_at BETWEEN')) return Promise.resolve([{ d: '2026-12-01', n: 1 }]);
      if (sql.includes('canceled_at BETWEEN')) return Promise.resolve([]);
      if (sql.includes('platform_metrics_daily')) return Promise.resolve({});
      if (sql.includes('SUM(status = ') && sql.includes('FROM tenants')) return Promise.resolve([{ total: 5, active: 3, pending: 1, suspended: 1, archived: 0 }]);
      if (sql.includes('GROUP BY status')) return Promise.resolve([{ status: 'ACTIVE', n: 2 }]);
      if (sql.includes('LEFT JOIN subscriptions')) return Promise.resolve([{ code: 'PRO', name: 'Pro', currency: 'USD', subs: 2, mrr: 98 }]);
      if (sql.includes("WHERE status = 'ACTIVE'")) return Promise.resolve([{ n: 2 }]);
      return Promise.resolve([]);
    });

    const out: any = await svc().analytics(PLATFORM as any, { from: '2026-12-01', to: '2026-12-02' });
    expect(out.range).toEqual({ from: '2026-12-01', to: '2026-12-02' });
    expect(out.series).toHaveLength(2); // inclusive 2-day window
    expect(out.snapshot.mrr).toBe(98);
    expect(out.snapshot.arr).toBe(98 * 12);
    expect(out.windowTotals.signups).toBe(2);
    expect(out.windowTotals.revenue).toBe(100);
    // Rollup persisted idempotently: one upsert per day in the window.
    const rollupCalls = h.dbQuery.mock.calls.filter((c) => String(c[0]).includes('platform_metrics_daily'));
    expect(rollupCalls.length).toBe(2);
    expect(String(rollupCalls[0]![0])).toContain('ON DUPLICATE KEY UPDATE');
  });
});

describe('PlatformService — settings', () => {
  it('reads settings and parses JSON values', async () => {
    h.dbQuery.mockResolvedValue([
      { setting_key: 'default_trial_days', value: '14', description: 'x', updated_at: null },
      { setting_key: 'public_registration_enabled', value: 'true', description: 'y', updated_at: null },
    ]);
    const out: any = await svc().getSettings(PLATFORM as any);
    expect(out.items[0]).toMatchObject({ key: 'default_trial_days', value: 14, type: 'number' });
    expect(out.items[1]).toMatchObject({ key: 'public_registration_enabled', value: true, type: 'boolean' });
  });

  it('rejects an unknown setting key', async () => {
    await expect(svc().updateSettings(PLATFORM as any, { nope: 1 })).rejects.toThrow(BadRequestException);
  });

  it('rejects an empty patch', async () => {
    await expect(svc().updateSettings(PLATFORM as any, {})).rejects.toThrow(BadRequestException);
  });

  it('coerces + persists a valid update and audits it', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM platform_settings') && sql.includes('SELECT'))
        return Promise.resolve([{ setting_key: 'maintenance_banner_enabled', value: 'true', description: '', updated_at: null }]);
      return Promise.resolve({});
    });
    await svc().updateSettings(PLATFORM as any, { maintenance_banner_enabled: 'true' });
    const upsert = h.dbQuery.mock.calls.find((c) => String(c[0]).includes('INSERT INTO platform_settings'));
    expect(upsert).toBeTruthy();
    expect(upsert![1][0]).toBe('maintenance_banner_enabled');
    expect(upsert![1][1]).toBe('true'); // JSON.stringify(true)
    expect(h.auditRecord).toHaveBeenCalledWith(expect.objectContaining({ action: 'PLATFORM_SETTINGS_UPDATED' }));
  });
});

describe('PlatformService — audit explorer', () => {
  it('delegates to AuditService with NO tenant (cross-tenant view)', async () => {
    h.auditQuery.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
    await svc().auditLog(PLATFORM as any, { action: 'LOGIN', page: '2' });
    expect(h.auditQuery).toHaveBeenCalledTimes(1);
    const [query, tenant] = h.auditQuery.mock.calls[0]!;
    expect(query).toMatchObject({ action: 'LOGIN', page: 2 });
    expect(tenant).toBeUndefined();
  });
});

describe('PlatformService — impersonation', () => {
  it('start is platform-only', async () => {
    await expect(svc().startImpersonation(TENANT as any, 100, undefined)).rejects.toThrow(ForbiddenException);
  });

  it('start rejects an unknown tenant', async () => {
    h.dbQuery.mockResolvedValue([]); // tenant lookup empty
    await expect(svc().startImpersonation(PLATFORM as any, 999, undefined)).rejects.toThrow(NotFoundException);
  });

  it('start closes prior sessions, inserts a new one, and audits', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM tenants WHERE id')) return Promise.resolve([{ id: 100, name: 'Acme' }]);
      if (sql.startsWith('INSERT INTO impersonation_sessions')) return Promise.resolve({ insertId: 42 });
      return Promise.resolve({});
    });
    const out: any = await svc().startImpersonation(PLATFORM as any, 100, 'support ticket #5', '1.2.3.4');
    expect(out).toMatchObject({ ok: true, sessionId: 42, tenantId: 100, tenantName: 'Acme' });
    expect(h.dbQuery.mock.calls.some((c) => String(c[0]).includes("SET status = 'ENDED'"))).toBe(true);
    expect(h.auditRecord).toHaveBeenCalledWith(expect.objectContaining({ action: 'IMPERSONATION_START' }));
  });

  it('stop ends the active session and audits it', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT id, tenant_id FROM impersonation_sessions')) return Promise.resolve([{ id: 42, tenant_id: 100 }]);
      return Promise.resolve({});
    });
    const out: any = await svc().stopImpersonation(IMPERSONATING as any);
    expect(out).toEqual({ ok: true, stopped: true });
    expect(h.auditRecord).toHaveBeenCalledWith(expect.objectContaining({ action: 'IMPERSONATION_STOP' }));
  });
});

describe('ImpersonationReadOnlyGuard — read-only enforcement', () => {
  const ctx = (method: string, user: any, allowed = false) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ method, user }) }),
      getHandler: () => ({}),
      getClass: () => ({}),
    }) as any;

  const guard = (allowed: boolean) =>
    new ImpersonationReadOnlyGuard({ getAllAndOverride: () => allowed } as any);

  it('allows any request when not impersonating', () => {
    expect(guard(false).canActivate(ctx('POST', PLATFORM))).toBe(true);
    expect(guard(false).canActivate(ctx('DELETE', PLATFORM))).toBe(true);
  });

  it('allows GET while impersonating', () => {
    expect(guard(false).canActivate(ctx('GET', IMPERSONATING))).toBe(true);
  });

  it('BLOCKS writes while impersonating', () => {
    expect(() => guard(false).canActivate(ctx('POST', IMPERSONATING))).toThrow(ForbiddenException);
    expect(() => guard(false).canActivate(ctx('PUT', IMPERSONATING))).toThrow(ForbiddenException);
    expect(() => guard(false).canActivate(ctx('PATCH', IMPERSONATING))).toThrow(ForbiddenException);
    expect(() => guard(false).canActivate(ctx('DELETE', IMPERSONATING))).toThrow(ForbiddenException);
  });

  it('allows a write explicitly marked @AllowDuringImpersonation (e.g. stop)', () => {
    expect(guard(true).canActivate(ctx('POST', IMPERSONATING))).toBe(true);
  });
});
