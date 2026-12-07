/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';

/**
 * Phase C — cross-subdomain sign-in handoff. Covers destination resolution
 * (platform → admin, tenant → its subdomain, else legacy) and the fail-closed
 * exchange of an invalid/expired ticket. DB + tokens mocked.
 */

const h = vi.hoisted(() => ({ issue: vi.fn(), consume: vi.fn() }));
vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  UserRepository: class {
    constructor(_db: unknown) {}
  },
  OrganizationRepository: class {
    constructor(_db: unknown) {}
  },
  hashPassword: vi.fn(),
  verifyPassword: vi.fn(),
}));

const { AuthService } = await import('../modules/auth/auth.service.js');

const db = { query: vi.fn() } as any;
const config = { JWT_SECRET: 'test-secret', JWT_EXPIRES_IN_SECONDS: 3600 } as any;
const audit = { record: vi.fn() } as any;
const tokens = { issue: h.issue, consume: h.consume } as any;

const svc = () => new AuthService(db, config, audit, tokens);

const base = {
  id: 7,
  email: 'u@x.io',
  fullName: 'U',
  status: 'ACTIVE',
  mustChangePassword: false,
  roles: [],
  permissions: [],
  organizationId: 1,
};
const PLATFORM = { ...base, tenantId: 1, tenantSubdomain: 'techive', scope: 'PLATFORM' as const };
const TENANT = { ...base, tenantId: 9, tenantSubdomain: 'acme', scope: 'TENANT' as const };
const TENANT_NO_SUB = { ...base, tenantId: 9, tenantSubdomain: null, scope: 'TENANT' as const };

beforeEach(() => vi.clearAllMocks());

describe('AuthService.issueHandoff — destination resolution', () => {
  it('routes a platform admin to the admin host', async () => {
    h.issue.mockResolvedValue('TICKET1');
    const out = await svc().issueHandoff(PLATFORM as any);
    expect(out.ticket).toBe('TICKET1');
    expect(out.destination).toEqual({ kind: 'admin', subdomain: null });
    expect(h.issue).toHaveBeenCalledWith(7, 'AUTH_HANDOFF');
  });

  it('routes a tenant user to their tenant subdomain', async () => {
    h.issue.mockResolvedValue('TICKET2');
    const out = await svc().issueHandoff(TENANT as any);
    expect(out.destination).toEqual({ kind: 'tenant', subdomain: 'acme' });
  });

  it('falls back to legacy when a tenant user has no subdomain', async () => {
    h.issue.mockResolvedValue('TICKET3');
    const out = await svc().issueHandoff(TENANT_NO_SUB as any);
    expect(out.destination).toEqual({ kind: 'legacy', subdomain: null });
  });
});

describe('AuthService.exchangeHandoff — fail closed', () => {
  it('rejects an unknown / used / expired ticket', async () => {
    h.consume.mockResolvedValue(null);
    await expect(svc().exchangeHandoff('nope')).rejects.toThrow(UnauthorizedException);
    expect(h.consume).toHaveBeenCalledWith('AUTH_HANDOFF', 'nope');
  });
});
