/* eslint-disable @typescript-eslint/no-explicit-any */
import { FakeSessions } from './helpers/fake-sessions.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';

/**
 * Workspace sign-in pages: a tenant's page accepts only that tenant's own
 * members, the administration page only platform admins, and the central page
 * everyone. A refused account gets exactly the wrong-password answer, so the page
 * never confirms that an account exists or what kind it is.
 */
const h = vi.hoisted(() => ({ verifyPassword: vi.fn(), hashPassword: vi.fn() }));
vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  UserRepository: class {
    constructor(_db: unknown) {}
  },
  OrganizationRepository: class {
    constructor(_db: unknown) {}
  },
  hashPassword: h.hashPassword,
  verifyPassword: h.verifyPassword,
}));

const { AuthService, mayUseWorkspaceLogin } = await import('../modules/auth/auth.service.js');

const audit = { record: vi.fn() } as any;
const config = { JWT_SECRET: 'test-secret', JWT_EXPIRES_IN_SECONDS: 3600 } as any;

type Acct = { platform: boolean; sub: string | null; status?: string };
const ACCOUNTS: Record<string, Acct> = {
  'super@x.io': { platform: true, sub: 'techive' },
  'admin@acme.io': { platform: false, sub: 'acme' },
  'admin@globex.io': { platform: false, sub: 'globex' },
  'gone@x.io': { platform: true, sub: 'techive', status: 'INACTIVE' },
};

function svc() {
  const db = {
    query: vi.fn(async (_sql: string, params: unknown[]) => {
      const email = Object.keys(ACCOUNTS)[Number(params[0]) - 1]!;
      return [{ subdomain: ACCOUNTS[email]!.sub }];
    }),
  } as any;
  const s = new AuthService(db, config, audit, {} as any, undefined, new FakeSessions() as any);
  const idOf = (email: string) => Object.keys(ACCOUNTS).indexOf(email) + 1;
  (s as any).users = {
    findByEmail: vi.fn(async (email: string) => {
      const a = ACCOUNTS[email];
      if (!a) return null;
      const id = idOf(email);
      return {
        id,
        email,
        full_name: email,
        password_hash: 'h',
        status: a.status ?? 'ACTIVE',
        email_verified_at: new Date(),
        organization_id: id, // the db mock maps org id → account
      };
    }),
    getRoles: vi.fn(async (id: number) => {
      const email = Object.keys(ACCOUNTS)[id - 1];
      if (!email) return []; // the dummy lookup made for an unknown email
      return ACCOUNTS[email]!.platform ? [{ code: 'SUPER_ADMIN' }] : [{ code: 'TENANT_ADMIN' }];
    }),
    getPermissionCodes: vi.fn(async () => []),
    touchLastLogin: vi.fn(),
  };
  // Two-step sign-in is covered in auth-mfa.spec; here it is off so a correct
  // sign-in returns a session directly.
  vi.spyOn((s as any).mfa, 'platformRequired').mockResolvedValue(false);
  vi.spyOn(s, 'loadAuthUser').mockImplementation(
    async (id: number) => ({ id, email: Object.keys(ACCOUNTS)[id - 1], roles: [] }) as any,
  );
  return s;
}

const TENANT = (sub: string) => ({ workspaceKind: 'tenant' as const, workspaceSubdomain: sub });
const ADMIN = { workspaceKind: 'admin' as const, workspaceSubdomain: null };

beforeEach(() => {
  vi.clearAllMocks();
  h.verifyPassword.mockResolvedValue(true);
});

describe('mayUseWorkspaceLogin', () => {
  const platform = { isPlatform: true, tenantSubdomain: 'techive' };
  const acme = { isPlatform: false, tenantSubdomain: 'acme' };
  it('tenant page: own members only', () => {
    expect(mayUseWorkspaceLogin(acme, TENANT('acme'))).toBe(true);
    expect(mayUseWorkspaceLogin(acme, TENANT('ACME'))).toBe(true);
    expect(mayUseWorkspaceLogin(acme, TENANT('globex'))).toBe(false);
    expect(mayUseWorkspaceLogin(platform, TENANT('techive'))).toBe(false); // even its home tenant
    expect(mayUseWorkspaceLogin(acme, { workspaceKind: 'tenant', workspaceSubdomain: '' })).toBe(
      false,
    );
    expect(mayUseWorkspaceLogin({ isPlatform: false, tenantSubdomain: null }, TENANT('acme'))).toBe(
      false,
    );
  });
  it('admin page: platform admins only; central page: everyone', () => {
    expect(mayUseWorkspaceLogin(platform, ADMIN)).toBe(true);
    expect(mayUseWorkspaceLogin(acme, ADMIN)).toBe(false);
    expect(mayUseWorkspaceLogin(platform, {})).toBe(true);
    expect(mayUseWorkspaceLogin(acme, { workspaceKind: null })).toBe(true);
  });
});

describe('AuthService.login on workspace sign-in pages', () => {
  const refused = async (email: string, ctx: any) => {
    const err = await svc()
      .login(email, 'pw', ctx)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect((err as Error).message).toBe('Invalid email or password.');
  };

  it('refuses a platform admin with the right password on a tenant page (wrong-password answer, audited)', async () => {
    await refused('super@x.io', TENANT('acme'));
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'LOGIN_FAILED', status: 'FAILED', resourceId: 'acme' }),
    );
    expect(audit.record).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'LOGIN' }));
  });

  it("refuses another tenant's user on a tenant page", async () => {
    await refused('admin@globex.io', TENANT('acme'));
  });

  it('a wrong password on a tenant page gets the identical answer', async () => {
    h.verifyPassword.mockResolvedValue(false);
    h.hashPassword.mockResolvedValue('scrypt$dummy');
    await refused('super@x.io', TENANT('acme'));
    await refused('admin@acme.io', TENANT('acme'));
    await refused('nobody@x.io', TENANT('acme'));
  });

  it('an unknown email still pays for a full password check (no timing shortcut)', async () => {
    h.hashPassword.mockResolvedValue('scrypt$dummy');
    await refused('nobody@x.io', {});
    // The check ran against the (process-wide) dummy hash, not skipped.
    expect(h.verifyPassword).toHaveBeenCalledWith('pw', expect.any(String));
  });

  it('does not reveal a deactivated platform account on a tenant page', async () => {
    await refused('gone@x.io', TENANT('acme')); // not "This account is deactivated"
  });

  it("accepts the tenant's own member on its page", async () => {
    const out = await svc().login('admin@acme.io', 'pw', TENANT('acme'));
    expect(out.token).toBeTruthy();
  });

  it('admin page: accepts a platform admin, refuses a tenant user', async () => {
    expect((await svc().login('super@x.io', 'pw', ADMIN)).token).toBeTruthy();
    await refused('admin@acme.io', ADMIN);
  });

  it('central sign-in (no workspace) accepts every account', async () => {
    expect((await svc().login('super@x.io', 'pw', {})).token).toBeTruthy();
    expect((await svc().login('admin@acme.io', 'pw', {})).token).toBeTruthy();
  });
});
