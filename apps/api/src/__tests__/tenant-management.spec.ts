/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenException } from '@nestjs/common';

/**
 * Unit tests for TenantManagementService (Phase 2.5). DB + collaborators are
 * mocked. Focus: platform-only access, direct verify/reject writes the right
 * state + audit, lifecycle transitions, and bulk aggregation.
 */

const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  auditRecord: vi.fn(),
  provision: vi.fn(),
  issue: vi.fn(),
  send: vi.fn(),
}));

vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));

const { TenantManagementService } = await import(
  '../modules/tenant-management/tenant-management.service.js'
);

const db = { query: h.dbQuery } as any;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
const audit = { record: h.auditRecord } as any;
const registration = { provision: h.provision } as any;
const tokens = { issue: h.issue } as any;
const mailer = { url: (p: string) => `http://x${p}`, buildInvite: () => ({ subject: 's', text: 't', html: 'h' }), send: h.send } as any;
const subdomains = {
  validate: (v: string) => String(v).trim().toLowerCase(),
  isAvailable: vi.fn().mockResolvedValue(true),
  slugify: (v: string) => String(v).toLowerCase(),
  isReserved: () => false,
} as any;

function make() {
  return new TenantManagementService(db, logger, audit, registration, tokens, mailer, subdomains);
}
const base = {
  email: 'x@y.z',
  fullName: 'X',
  status: 'ACTIVE',
  mustChangePassword: false,
  roles: ['SUPER_ADMIN'],
  permissions: [],
  organizationId: 1,
  tenantId: 1,
};
const PLATFORM = { ...base, id: 1, scope: 'PLATFORM' as const };
const TENANT = { ...base, id: 2, roles: ['TENANT_ADMIN'], scope: 'TENANT' as const };

beforeEach(() => {
  vi.clearAllMocks();
  // Default: tenant lookups return a row; everything else empty.
  h.dbQuery.mockImplementation(async (sql: string) => {
    if (/FROM tenants WHERE id = \?/i.test(sql))
      return [{ id: 5, name: 'Acme', status: 'PENDING', verification_status: 'UNVERIFIED' }];
    if (/SUM\(status = 'ACTIVE'\)/i.test(sql)) return [{ total: 3, active: 2 }];
    return [];
  });
});

describe('TenantManagementService platform guard', () => {
  it('forbids a non-platform (tenant) user on every entry point', async () => {
    const svc = make();
    await expect(svc.dashboardStats(TENANT as any)).rejects.toThrow(ForbiddenException);
    await expect(svc.list(TENANT as any, {})).rejects.toThrow(ForbiddenException);
    await expect(svc.getDetail(TENANT as any, 5)).rejects.toThrow(ForbiddenException);
    await expect(svc.verify(TENANT as any, 5, {})).rejects.toThrow(ForbiddenException);
    await expect(svc.setLifecycle(TENANT as any, 5, 'suspend')).rejects.toThrow(ForbiddenException);
  });

  it('allows a platform user to read stats', async () => {
    const svc = make();
    const s = await svc.dashboardStats(PLATFORM as any);
    expect(s.total).toBe(3);
    expect(s.subscriptionAvailable).toBe(true); // subscription tiles live (Phase 3)
  });
});

describe('verify / reject', () => {
  it('direct-verifies a tenant with VERIFIED + DIRECT and audits it', async () => {
    const svc = make();
    await svc.verify(PLATFORM as any, 5, { decision: 'VERIFY', note: 'checked docs' });
    const update = h.dbQuery.mock.calls.find((c) => /verification_status = 'VERIFIED'/i.test(c[0]));
    expect(update).toBeTruthy();
    expect(h.auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'TENANT_VERIFIED', resourceType: 'tenant' }),
    );
  });

  it('rejects a tenant with REJECTED and audits it', async () => {
    const svc = make();
    await svc.verify(PLATFORM as any, 5, { decision: 'REJECT', note: 'bad' });
    const update = h.dbQuery.mock.calls.find((c) => /verification_status = 'REJECTED'/i.test(c[0]));
    expect(update).toBeTruthy();
    expect(h.auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'TENANT_REJECTED' }),
    );
  });
});

describe('lifecycle', () => {
  it('suspend sets SUSPENDED + suspended_at and audits', async () => {
    const svc = make();
    await svc.setLifecycle(PLATFORM as any, 5, 'suspend', 'policy');
    expect(h.dbQuery.mock.calls.some((c) => /status = 'SUSPENDED'/i.test(c[0]))).toBe(true);
    expect(h.auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'TENANT_SUSPEND' }),
    );
  });

  it('archive sets ARCHIVED + archived_at', async () => {
    const svc = make();
    await svc.setLifecycle(PLATFORM as any, 5, 'archive');
    expect(h.dbQuery.mock.calls.some((c) => /status = 'ARCHIVED'/i.test(c[0]))).toBe(true);
  });
});

describe('bulk', () => {
  it('aggregates per-item results', async () => {
    const svc = make();
    const res = (await svc.bulk(PLATFORM as any, { ids: [5, 5, 6], action: 'suspend' })) as any;
    // 5 and 6 (deduped to 2 unique)
    expect(res.summary.total).toBe(2);
    expect(res.results).toHaveLength(2);
  });

  it('rejects an empty selection', async () => {
    const svc = make();
    await expect(svc.bulk(PLATFORM as any, { ids: [], action: 'suspend' })).rejects.toThrow(
      /No tenants selected/,
    );
  });
});

describe('custom domains (Phase E)', () => {
  it('setCustomDomain is platform-only and validates the domain', async () => {
    await expect(make().setCustomDomain(TENANT as any, 5, 'attendance.acme.com')).rejects.toThrow();
    const svc = make();
    h.dbQuery.mockImplementation((sql: string) => {
      if (/FROM tenants WHERE id/i.test(sql)) return Promise.resolve([{ id: 5, name: 'Acme', custom_domain: null }]);
      return Promise.resolve([]); // no clash + UPDATE
    });
    await expect(svc.setCustomDomain(PLATFORM as any, 5, 'not a domain')).rejects.toThrow(/valid/i);
  });

  it('setCustomDomain returns the DNS TXT record to add', async () => {
    const svc = make();
    h.dbQuery.mockImplementation((sql: string) => {
      if (/FROM tenants WHERE id/i.test(sql)) return Promise.resolve([{ id: 5, name: 'Acme', custom_domain: null }]);
      return Promise.resolve([]);
    });
    const out = (await svc.setCustomDomain(PLATFORM as any, 5, 'Attendance.Acme.com')) as any;
    expect(out.domain).toBe('attendance.acme.com');
    expect(out.status).toBe('PENDING');
    expect(out.dnsRecord.type).toBe('TXT');
    expect(out.dnsRecord.name).toBe('_techive-verify.attendance.acme.com');
    expect(String(out.dnsRecord.value)).toMatch(/^techive-verify=/);
  });

  it('verifyCustomDomain marks VERIFIED when the TXT token matches, FAILED otherwise', async () => {
    const svc = make();
    h.dbQuery.mockImplementation((sql: string) => {
      if (/FROM tenants WHERE id/i.test(sql))
        return Promise.resolve([
          { id: 5, name: 'Acme', custom_domain: 'attendance.acme.com', custom_domain_token: 'techive-verify=abc' },
        ]);
      return Promise.resolve([]);
    });
    (svc as any).lookupTxt = vi.fn().mockResolvedValue(['techive-verify=abc']);
    expect(await svc.verifyCustomDomain(PLATFORM as any, 5)).toMatchObject({ verified: true, status: 'VERIFIED' });

    (svc as any).lookupTxt = vi.fn().mockResolvedValue(['something-else']);
    expect(await svc.verifyCustomDomain(PLATFORM as any, 5)).toMatchObject({ verified: false, status: 'FAILED' });
  });

  it('activateCustomDomain requires a verified domain', async () => {
    const svc = make();
    h.dbQuery.mockImplementation((sql: string) => {
      if (/FROM tenants WHERE id/i.test(sql))
        return Promise.resolve([{ id: 5, name: 'Acme', custom_domain: 'x.acme.com', custom_domain_status: 'PENDING' }]);
      return Promise.resolve([]);
    });
    await expect(svc.activateCustomDomain(PLATFORM as any, 5)).rejects.toThrow(/Verify/i);
  });
});
