/* eslint-disable @typescript-eslint/no-explicit-any */
import { FakeSessions } from './helpers/fake-sessions.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UnauthorizedException, ForbiddenException, NotFoundException } from '@nestjs/common';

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
const tokens = { issue: h.issue, consume: h.consume, consumeWithContext: h.consume } as any;

const svc = () => new AuthService(db, config, audit, tokens, undefined, new FakeSessions() as any);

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
// Switching workspaces requires the `workspaces.switch` permission (super-admin).
const PLATFORM = {
  ...base,
  tenantId: 1,
  tenantSubdomain: 'techive',
  scope: 'PLATFORM' as const,
  permissions: ['workspaces.switch'],
};
const TENANT = { ...base, tenantId: 9, tenantSubdomain: 'acme', scope: 'TENANT' as const };
const TENANT_NO_SUB = { ...base, tenantId: 9, tenantSubdomain: null, scope: 'TENANT' as const };
// A (hypothetical) tenant-scoped holder of the switch permission — used to cover
// the own-vs-other ownership branch independently of the permission gate.
const TENANT_SWITCH = {
  ...base,
  tenantId: 9,
  tenantSubdomain: 'acme',
  scope: 'TENANT' as const,
  permissions: ['workspaces.switch'],
};

beforeEach(() => vi.clearAllMocks());

describe('AuthService.issueHandoff — destination resolution', () => {
  it('routes a platform admin to the admin host', async () => {
    h.issue.mockResolvedValue('TICKET1');
    const out = await svc().issueHandoff(PLATFORM as any);
    expect(out.ticket).toBe('TICKET1');
    expect(out.destination).toEqual({ kind: 'admin', subdomain: null });
    expect(h.issue).toHaveBeenCalledWith(7, 'AUTH_HANDOFF', 'admin');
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

describe('AuthService.issueHandoff — target authorization (workspace switch)', () => {
  const found = (id: number, name: string) => db.query.mockResolvedValue([{ id, name }]) as unknown;

  it('platform admin may open the admin workspace', async () => {
    h.issue.mockResolvedValue('T');
    const out = await svc().issueHandoff(PLATFORM as any, { kind: 'admin' });
    expect(out.destination).toEqual({ kind: 'admin', subdomain: null });
  });

  it('a user without workspaces.switch cannot switch at all (no ticket, audited)', async () => {
    await expect(
      svc().issueHandoff(TENANT as any, { kind: 'tenant', subdomain: 'acme' }),
    ).rejects.toThrow(ForbiddenException);
    expect(h.issue).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'WORKSPACE_SWITCH', status: 'FAILED' }),
    );
  });

  it('a tenant-scoped holder is still forbidden from the admin workspace (audited)', async () => {
    await expect(svc().issueHandoff(TENANT_SWITCH as any, { kind: 'admin' })).rejects.toThrow(
      ForbiddenException,
    );
    expect(h.issue).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'WORKSPACE_SWITCH', status: 'FAILED' }),
    );
  });

  it('platform admin may switch into any existing tenant (audited SUCCESS)', async () => {
    found(22, 'Globex');
    h.issue.mockResolvedValue('T');
    const out = await svc().issueHandoff(PLATFORM as any, { kind: 'tenant', subdomain: 'globex' });
    expect(out.destination).toEqual({ kind: 'tenant', subdomain: 'globex' });
    // The ticket is bound to the workspace it was authorized for.
    expect(h.issue).toHaveBeenCalledWith(7, 'AUTH_HANDOFF', 'tenant:globex');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'WORKSPACE_SWITCH',
        status: 'SUCCESS',
        resourceId: 'globex',
        tenantId: 22,
      }),
    );
  });

  it('platform admin switching to an unknown tenant is 404 (no ticket)', async () => {
    db.query.mockResolvedValue([]);
    await expect(
      svc().issueHandoff(PLATFORM as any, { kind: 'tenant', subdomain: 'ghost' }),
    ).rejects.toThrow(NotFoundException);
    expect(h.issue).not.toHaveBeenCalled();
  });

  it('a permitted tenant-scoped holder may switch into their OWN workspace', async () => {
    found(9, 'Acme');
    h.issue.mockResolvedValue('T');
    const out = await svc().issueHandoff(TENANT_SWITCH as any, {
      kind: 'tenant',
      subdomain: 'acme',
    });
    expect(out.destination).toEqual({ kind: 'tenant', subdomain: 'acme' });
  });

  it('a permitted tenant-scoped holder still cannot switch into another tenant (404, audited)', async () => {
    found(22, 'Globex'); // the other tenant exists, but it is not theirs
    await expect(
      svc().issueHandoff(TENANT_SWITCH as any, { kind: 'tenant', subdomain: 'globex' }),
    ).rejects.toThrow(NotFoundException);
    expect(h.issue).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'WORKSPACE_SWITCH', status: 'FAILED' }),
    );
  });
});

describe('AuthService.exchangeHandoff — fail closed', () => {
  it('rejects an unknown / used / expired ticket', async () => {
    h.consume.mockResolvedValue(null);
    await expect(svc().exchangeHandoff('nope')).rejects.toThrow(UnauthorizedException);
    expect(h.consume).toHaveBeenCalledWith('AUTH_HANDOFF', 'nope');
  });
});

describe('AuthService handoff — workspace-bound session', () => {
  const claims = (token: string) =>
    JSON.parse(Buffer.from(token.split('.')[1]!, 'base64').toString('utf8'));

  it('mints a session carrying the workspace the ticket was authorized for', async () => {
    const s = svc();
    vi.spyOn(s, 'loadAuthUser').mockResolvedValue({ ...PLATFORM } as any);
    h.consume.mockResolvedValue({ userId: 7, context: 'tenant:globex' });
    const out = await s.exchangeHandoff('T');
    expect(claims(out.token).ws).toBe('tenant:globex');
    expect(out.user.sessionWorkspace).toBe('tenant:globex');
  });

  it('a ticket with no workspace (issued before migration 039) mints an unbound session', async () => {
    const s = svc();
    vi.spyOn(s, 'loadAuthUser').mockResolvedValue({ ...PLATFORM } as any);
    h.consume.mockResolvedValue({ userId: 7, context: null });
    const out = await s.exchangeHandoff('T');
    expect(claims(out.token).ws).toBeUndefined();
    expect(out.user.sessionWorkspace).toBeNull();
  });

  it('authenticate() exposes the claim as sessionWorkspace (null for a password sign-in)', async () => {
    const s = svc();
    vi.spyOn(s, 'loadAuthUser').mockImplementation(async () => ({ ...PLATFORM }) as any);
    h.consume.mockResolvedValue({ userId: 7, context: 'tenant:globex' });
    const { token } = await s.exchangeHandoff('T');
    expect((await s.authenticate(token))?.sessionWorkspace).toBe('tenant:globex');

    const { signJwt } = await import('../modules/auth/jwt.util.js');
    const plain = signJwt(
      { sub: 7, email: 'u@x.io', sid: (s as any).sessions.seed(7) },
      'test-secret',
      60,
    );
    expect(claims(plain).ws).toBeUndefined();
    expect((await s.authenticate(plain))?.sessionWorkspace).toBeNull();
  });
});
