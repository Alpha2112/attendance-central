/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UnauthorizedException, BadRequestException } from '@nestjs/common';

/**
 * Two-step verification for platform admins: the password step returns a
 * challenge (never a session); enrollment → code → recovery codes; sign-in with
 * a code (no replay) or a one-time recovery code; 5 wrong codes kill the
 * challenge; password-only platform sessions are refused; handoff keeps `mfa`.
 */
vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  UserRepository: class {
    constructor(_db: unknown) {}
  },
  OrganizationRepository: class {
    constructor(_db: unknown) {}
  },
  hashPassword: vi.fn(async () => 'scrypt$dummy'),
  verifyPassword: vi.fn(async (pw: string) => pw === 'right-password'),
}));

const { AuthService, MFA_MAX_ATTEMPTS } = await import('../modules/auth/auth.service.js');
const { totpAt, totpStep } = await import('../modules/auth/totp.js');
const { signJwt } = await import('../modules/auth/jwt.util.js');

const config = {
  JWT_SECRET: 'test-secret',
  JWT_EXPIRES_IN_SECONDS: 3600,
  MFA_ENCRYPTION_KEY: 'test-mfa-key-test-mfa-key-test-mfa-key',
  PLATFORM_MFA_REQUIRED: true,
} as any;

let user: any;
/** The signing-in account's roles/permissions and its workspace's policy. */
let acct: { roles: string[]; perms: string[]; tenantPolicy: string };
let tokenRows: any[];
let audit: { record: ReturnType<typeof vi.fn> };

/** Minimal SQL fake for the statements AuthService runs against users. */
function fakeDb() {
  return {
    query: vi.fn(async (sql: string, p: any[]) => {
      if (sql.includes('FROM organizations o JOIN tenants')) {
        return [{ subdomain: 'techive', mfa_policy: acct.tenantPolicy }];
      }
      if (sql.includes('FROM platform_settings')) return [];
      if (sql.startsWith('UPDATE users SET mfa_secret_enc = ?')) {
        if (!user.mfa_enabled_at) user.mfa_secret_enc = p[0];
        return { affectedRows: 1 };
      }
      if (sql.startsWith('UPDATE users SET mfa_enabled_at')) {
        Object.assign(user, {
          mfa_enabled_at: p[0],
          mfa_last_step: p[1],
          mfa_recovery_hashes: p[2],
          mfa_failed_attempts: 0,
        });
        return { affectedRows: 1 };
      }
      if (sql.startsWith('UPDATE users SET mfa_failed_attempts = mfa_failed_attempts + 1')) {
        user.mfa_failed_attempts = (user.mfa_failed_attempts ?? 0) + 1;
        return { affectedRows: 1 };
      }
      if (sql.startsWith('SELECT mfa_failed_attempts')) {
        return [{ mfa_failed_attempts: user.mfa_failed_attempts ?? 0 }];
      }
      if (sql.startsWith('UPDATE users SET mfa_locked_until')) {
        user.mfa_locked_until = p[0];
        user.mfa_failed_attempts = 0;
        return { affectedRows: 1 };
      }
      if (sql.startsWith('UPDATE users SET mfa_failed_attempts = 0')) {
        user.mfa_failed_attempts = 0;
        user.mfa_locked_until = null;
        return { affectedRows: 1 };
      }
      if (sql.startsWith('UPDATE users SET mfa_last_step')) {
        const [step] = p;
        if (user.mfa_last_step != null && user.mfa_last_step >= step) return { affectedRows: 0 };
        user.mfa_last_step = step;
        return { affectedRows: 1 };
      }
      if (sql.startsWith('UPDATE users SET mfa_recovery_hashes')) {
        if (user.mfa_recovery_hashes !== p[2]) return { affectedRows: 0 };
        user.mfa_recovery_hashes = p[0];
        return { affectedRows: 1 };
      }
      return [];
    }),
  } as any;
}

/** In-memory TokensService with the same semantics as the real one. */
function fakeTokens() {
  let n = 0;
  return {
    issue: vi.fn(async (userId: number, type: string, context: string | null = null) => {
      tokenRows = tokenRows.filter((t) => !(t.userId === userId && t.type === type && !t.used));
      const raw = `raw-${++n}`;
      tokenRows.push({ id: n, raw, userId, type, context, attempts: 0, used: false });
      return raw;
    }),
    peek: vi.fn(async (type: string, raw: string) => {
      const t = tokenRows.find((x) => x.raw === raw && x.type === type && !x.used);
      return t ? { id: t.id, userId: t.userId, context: t.context, attempts: t.attempts } : null;
    }),
    recordFailedAttempt: vi.fn(async (id: number, max: number) => {
      const t = tokenRows.find((x) => x.id === id && !x.used);
      if (!t) return 0;
      t.attempts++;
      if (t.attempts >= max) t.used = true;
      return t.used ? 0 : max - t.attempts;
    }),
    consumeById: vi.fn(async (id: number) => {
      const t = tokenRows.find((x) => x.id === id && !x.used);
      if (!t) return false;
      t.used = true;
      return true;
    }),
    consumeWithContext: vi.fn(async (type: string, raw: string) => {
      const t = tokenRows.find((x) => x.raw === raw && x.type === type && !x.used);
      if (!t) return null;
      t.used = true;
      return { userId: t.userId, context: t.context };
    }),
  } as any;
}

function svc() {
  const s = new AuthService(fakeDb(), config, audit as any, fakeTokens());
  (s as any).users = {
    findByEmail: vi.fn(async (e: string) => (e === user.email ? user : null)),
    findById: vi.fn(async (id: number) => (id === user.id ? user : null)),
    getRoles: vi.fn(async () => acct.roles.map((code) => ({ code }))),
    getPermissionCodes: vi.fn(async () => acct.perms),
    touchLastLogin: vi.fn(),
  };
  vi.spyOn(s, 'loadAuthUser').mockImplementation(
    async () =>
      ({
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        roles: ['SUPER_ADMIN'],
        permissions: ['workspaces.switch'],
        scope: 'PLATFORM',
        tenantId: 1,
      }) as any,
  );
  return s;
}

const claims = (t: string) => JSON.parse(Buffer.from(t.split('.')[1]!, 'base64').toString('utf8'));
const secretOf = async (s: any, challenge: string) => (await s.mfaEnrollStart(challenge)).secret;

/** Enrolls the admin and returns the secret + recovery codes. */
async function enroll(s: any) {
  const r: any = await s.login(user.email, 'right-password');
  const secret = await secretOf(s, r.challenge);
  const now = Date.now();
  const done = await s.mfaEnrollConfirm(r.challenge, totpAt(secret, totpStep(now) - 1));
  return { secret, recoveryCodes: done.recoveryCodes as string[], session: done };
}

beforeEach(() => {
  vi.clearAllMocks();
  acct = { roles: ['SUPER_ADMIN'], perms: ['workspaces.switch'], tenantPolicy: 'OFF' };
  audit = { record: vi.fn() };
  tokenRows = [];
  user = {
    id: 7,
    email: 'super@x.io',
    full_name: 'Super',
    password_hash: 'h',
    status: 'ACTIVE',
    email_verified_at: new Date(),
    organization_id: 1,
    mfa_secret_enc: null,
    mfa_enabled_at: null,
    mfa_last_step: null,
    mfa_recovery_hashes: null,
  };
});

describe('two-step verification — enrollment', () => {
  it('a platform admin password sign-in returns an enroll challenge, never a session', async () => {
    const r: any = await svc().login(user.email, 'right-password');
    expect(r).toMatchObject({ mfaRequired: 'enroll' });
    expect(r.token).toBeUndefined();
    expect(audit.record).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'LOGIN' }));
  });

  it('stores the secret encrypted, activates on a valid code, returns recovery codes + an mfa session', async () => {
    const s = svc();
    const { secret, recoveryCodes, session } = await enroll(s);
    expect(user.mfa_secret_enc).toMatch(/^enc:v1:/);
    expect(user.mfa_secret_enc).not.toContain(secret);
    expect(user.mfa_enabled_at).toBeInstanceOf(Date);
    expect(recoveryCodes).toHaveLength(10);
    expect(user.mfa_recovery_hashes).not.toContain(recoveryCodes[0]); // only hashes stored
    expect(claims(session.token).mfa).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'MFA_ENABLED' }));
  });

  it('a wrong code does not activate it', async () => {
    const s = svc();
    const r: any = await s.login(user.email, 'right-password');
    await secretOf(s, r.challenge);
    await expect(s.mfaEnrollConfirm(r.challenge, '000000')).rejects.toThrow(UnauthorizedException);
    expect(user.mfa_enabled_at).toBeNull();
  });

  it('cannot re-enroll over an active authenticator', async () => {
    const s = svc();
    await enroll(s);
    const r: any = await s.login(user.email, 'right-password');
    expect(r.mfaRequired).toBe('verify');
    await expect(s.mfaEnrollStart(r.challenge)).rejects.toThrow(BadRequestException);
  });
});

describe('two-step verification — sign-in', () => {
  it('a current code completes the sign-in; the same code cannot be used again', async () => {
    const s = svc();
    const { secret } = await enroll(s); // used step now-1
    const code = totpAt(secret, totpStep(Date.now()));
    const r1: any = await s.login(user.email, 'right-password');
    const ok = await s.mfaVerify(r1.challenge, code);
    expect(claims(ok.token).mfa).toBe(true);
    const r2: any = await s.login(user.email, 'right-password');
    await expect(s.mfaVerify(r2.challenge, code)).rejects.toThrow(/not valid/);
  });

  it('a recovery code works exactly once and is audited', async () => {
    const s = svc();
    const { recoveryCodes } = await enroll(s);
    const r1: any = await s.login(user.email, 'right-password');
    await s.mfaVerify(r1.challenge, recoveryCodes[3]!.toLowerCase());
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'MFA_RECOVERY_CODE_USED' }),
    );
    expect(JSON.parse(user.mfa_recovery_hashes)).toHaveLength(9);
    const r2: any = await s.login(user.email, 'right-password');
    await expect(s.mfaVerify(r2.challenge, recoveryCodes[3]!)).rejects.toThrow(/not valid/);
  });

  it(`${MFA_MAX_ATTEMPTS} wrong codes invalidate the challenge (even the right code then fails)`, async () => {
    const s = svc();
    const { secret } = await enroll(s);
    const r: any = await s.login(user.email, 'right-password');
    for (let i = 1; i < MFA_MAX_ATTEMPTS; i++) {
      await expect(s.mfaVerify(r.challenge, '000000')).rejects.toThrow(/not valid/);
    }
    await expect(s.mfaVerify(r.challenge, '000000')).rejects.toThrow(/Too many wrong codes/);
    await expect(s.mfaVerify(r.challenge, totpAt(secret, totpStep(Date.now())))).rejects.toThrow(
      /expired/,
    );
  });

  it('a challenge is single-use', async () => {
    const s = svc();
    const { secret } = await enroll(s);
    const r: any = await s.login(user.email, 'right-password');
    await s.mfaVerify(r.challenge, totpAt(secret, totpStep(Date.now())));
    await expect(
      s.mfaVerify(r.challenge, totpAt(secret, totpStep(Date.now()) + 1)),
    ).rejects.toThrow(/expired/);
  });

  it('a wrong password never reaches the second step', async () => {
    await expect(svc().login(user.email, 'wrong')).rejects.toThrow(UnauthorizedException);
    expect(tokenRows).toHaveLength(0);
  });
});

describe('two-step verification — sessions', () => {
  it('refuses a platform session that did not pass two-step verification', async () => {
    const s = svc();
    const passwordOnly = signJwt({ sub: 7, email: user.email }, 'test-secret', 60);
    expect(await s.authenticate(passwordOnly)).toBeNull();
    const withMfa = signJwt({ sub: 7, email: user.email, mfa: true }, 'test-secret', 60);
    expect((await s.authenticate(withMfa))?.sessionMfa).toBe(true);
  });

  it('a workspace handoff from an mfa session keeps mfa (and the workspace)', async () => {
    const s = svc();
    const me: any = { ...(await s.loadAuthUser(7)), sessionMfa: true };
    const db = (s as any).db;
    db.query.mockImplementationOnce(async () => [{ id: 22, name: 'Globex' }]);
    const { ticket } = await s.issueHandoff(me, { kind: 'tenant', subdomain: 'globex' });
    const out = await s.exchangeHandoff(ticket);
    expect(claims(out.token)).toMatchObject({ ws: 'tenant:globex', mfa: true });
    expect(await s.authenticate(out.token)).not.toBeNull();
  });

  it('a handoff from a password-only session does not gain mfa', async () => {
    const s = svc();
    const me: any = { ...(await s.loadAuthUser(7)), sessionMfa: false };
    const { ticket } = await s.issueHandoff(me);
    const out = await s.exchangeHandoff(ticket);
    expect(claims(out.token).mfa).toBeUndefined();
    expect(await s.authenticate(out.token)).toBeNull();
  });
});

describe('two-step verification — workspace policy at sign-in', () => {
  const tenantUser = (perms: string[], policy: string) => {
    acct = { roles: ['TENANT_ADMIN'], perms, tenantPolicy: policy };
  };

  it('OFF: a tenant user without it gets a session directly', async () => {
    tenantUser(['users.edit'], 'OFF');
    const r: any = await svc().login(user.email, 'right-password');
    expect(r.token).toBeTruthy();
  });

  it('ALL: every tenant user must set it up first', async () => {
    tenantUser(['devices.view'], 'ALL');
    expect(await svc().login(user.email, 'right-password')).toMatchObject({
      mfaRequired: 'enroll',
    });
  });

  it('ADMINS: only administrators must', async () => {
    tenantUser(['users.edit'], 'ADMINS');
    expect(await svc().login(user.email, 'right-password')).toMatchObject({
      mfaRequired: 'enroll',
    });
    tenantUser(['devices.view'], 'ADMINS');
    expect(((await svc().login(user.email, 'right-password')) as any).token).toBeTruthy();
  });

  it('an account that turned it on is always asked for a code, whatever the policy', async () => {
    const s = svc();
    await enroll(s);
    tenantUser(['devices.view'], 'OFF');
    expect(await s.login(user.email, 'right-password')).toMatchObject({ mfaRequired: 'verify' });
  });
});

describe('two-step verification — account protection', () => {
  it('wrong codes count across new challenges and lock the account (new challenges cannot be farmed)', async () => {
    const s = svc();
    await enroll(s);
    for (let i = 0; i < 9; i++) {
      const r: any = await s.login(user.email, 'right-password');
      await expect(s.mfaVerify(r.challenge, '000000')).rejects.toThrow(/not valid/);
    }
    const r: any = await s.login(user.email, 'right-password');
    await expect(s.mfaVerify(r.challenge, '000000')).rejects.toThrow(/locked/);
    expect(user.mfa_locked_until).toBeInstanceOf(Date);
    const again: any = await s.login(user.email, 'right-password');
    await expect(s.mfaVerify(again.challenge, '123456')).rejects.toThrow(/locked/);
  });

  it('sessions issued before "sign out everywhere" are refused; the one issued after works', async () => {
    const s = svc();
    const old = signJwt({ sub: 7, email: user.email, mfa: true }, 'test-secret', 60);
    const cutoff = Date.now() + 2000;
    (s.loadAuthUser as any).mockImplementation(async () => ({
      id: 7,
      email: user.email,
      roles: ['SUPER_ADMIN'],
      permissions: [],
      scope: 'PLATFORM',
      sessionsValidAfter: cutoff,
    }));
    expect(await s.authenticate(old)).toBeNull();
    await new Promise((r) => setTimeout(r, 2100));
    const fresh = signJwt({ sub: 7, email: user.email, mfa: true }, 'test-secret', 60);
    expect(await s.authenticate(fresh)).not.toBeNull();
  });
});
