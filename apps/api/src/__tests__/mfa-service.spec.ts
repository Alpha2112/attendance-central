/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';

/**
 * MfaService — two-step sign-in policy, per-account lockout, self-service
 * (turn on / replace / new recovery codes / turn off) and administration
 * (workspace policy, member reset, platform requirement). In-memory SQL fake.
 */
vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  verifyPassword: vi.fn(async (pw: string) => pw === 'right-password'),
}));

const { MfaService, MFA_LOCK_THRESHOLD } = await import('../modules/auth/mfa.service.js');
const { totpAt, totpStep, hashRecoveryCode } = await import('../modules/auth/totp.js');

type Row = Record<string, any>;
let users: Record<number, Row>;
let tenants: Record<number, Row>;
let roles: Record<number, string[]>;
let perms: Record<number, string[]>;
let settings: Record<string, unknown>;
let audit: { record: ReturnType<typeof vi.fn> };
let mailer: { send: ReturnType<typeof vi.fn> };
let tokensRevokedFor: number[];
/** Rows written to security_notices (the bell), as [userId, kind, detail, ip, ua, byAdmin, family]. */
let notices: any[][];

const ORG_TENANT: Record<number, number> = { 21: 11, 22: 12, 1: 3 };

function db() {
  return {
    query: vi.fn(async (sql: string, p: any[] = []) => {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (q.startsWith('UPDATE auth_sessions')) return { affectedRows: 0 };
      if (q.startsWith('UPDATE trusted_devices')) return { affectedRows: 0 };
      if (q.startsWith('INSERT INTO security_notices')) {
        notices.push(p);
        return { affectedRows: 1 };
      }
      if (q.startsWith('SELECT u.*, o.tenant_id FROM users u')) {
        const u = users[p[0]];
        return u ? [{ ...u, tenant_id: ORG_TENANT[u.organization_id] ?? null }] : [];
      }
      if (q.startsWith('SELECT r.code FROM user_roles'))
        return (roles[p[0]] ?? []).map((code) => ({ code }));
      if (q.startsWith('SELECT DISTINCT p.code'))
        return (perms[p[0]] ?? []).map((code) => ({ code }));
      if (q.startsWith('SELECT t.id, t.subdomain, t.mfa_policy')) {
        const t = tenants[ORG_TENANT[p[0]]!];
        return t ? [{ id: t.id, subdomain: t.subdomain, mfa_policy: t.mfa_policy }] : [];
      }
      if (q.startsWith('SELECT value FROM platform_settings')) {
        return p[0] in settings ? [{ value: JSON.stringify(settings[p[0]]) }] : [];
      }
      if (q.startsWith('INSERT INTO platform_settings')) {
        settings[p[0]] = JSON.parse(p[1]);
        return { affectedRows: 1 };
      }
      if (q.startsWith('UPDATE users SET mfa_pending_secret_enc = ?')) {
        users[p[1]]!.mfa_pending_secret_enc = p[0];
        return { affectedRows: 1 };
      }
      if (q.startsWith('UPDATE users SET mfa_secret_enc = mfa_pending_secret_enc')) {
        const u = users[p[3]]!;
        if (u.mfa_pending_secret_enc !== p[4]) return { affectedRows: 0 };
        Object.assign(u, {
          mfa_secret_enc: u.mfa_pending_secret_enc,
          mfa_pending_secret_enc: null,
          mfa_enabled_at: u.mfa_enabled_at ?? p[0],
          mfa_last_step: p[1],
          mfa_recovery_hashes: p[2] ?? u.mfa_recovery_hashes,
          mfa_failed_attempts: 0,
          mfa_locked_until: null,
          mfa_opted_out_at: null,
        });
        return { affectedRows: 1 };
      }
      if (q.startsWith('UPDATE users SET mfa_last_step = ?')) {
        const u = users[p[1]]!;
        if (u.mfa_last_step != null && u.mfa_last_step >= p[2]) return { affectedRows: 0 };
        u.mfa_last_step = p[0];
        return { affectedRows: 1 };
      }
      if (q.startsWith('UPDATE users SET mfa_recovery_hashes = ? WHERE id = ? AND')) {
        const u = users[p[1]]!;
        if (u.mfa_recovery_hashes !== p[2]) return { affectedRows: 0 };
        u.mfa_recovery_hashes = p[0];
        return { affectedRows: 1 };
      }
      if (q.startsWith('UPDATE users SET mfa_recovery_hashes = ?')) {
        users[p[1]]!.mfa_recovery_hashes = p[0];
        return { affectedRows: 1 };
      }
      if (q.startsWith('UPDATE users SET mfa_failed_attempts = mfa_failed_attempts + 1')) {
        users[p[0]]!.mfa_failed_attempts = (users[p[0]]!.mfa_failed_attempts ?? 0) + 1;
        return { affectedRows: 1 };
      }
      if (q.startsWith('SELECT mfa_failed_attempts'))
        return [{ mfa_failed_attempts: users[p[0]]!.mfa_failed_attempts }];
      if (q.startsWith('UPDATE users SET mfa_locked_until = ?')) {
        Object.assign(users[p[1]]!, { mfa_locked_until: p[0], mfa_failed_attempts: 0 });
        return { affectedRows: 1 };
      }
      if (q.startsWith('UPDATE users SET mfa_failed_attempts = 0')) {
        Object.assign(users[p[0]]!, { mfa_failed_attempts: 0, mfa_locked_until: null });
        return { affectedRows: 1 };
      }
      if (q.startsWith('UPDATE users SET mfa_opted_out_at = NOW(6)')) {
        users[p[0]]!.mfa_opted_out_at = new Date();
        return { affectedRows: 1 };
      }
      if (q.startsWith('UPDATE users SET sessions_valid_after')) {
        users[p[1]]!.sessions_valid_after = p[0];
        return { affectedRows: 1 };
      }
      if (q.startsWith('UPDATE user_tokens SET used_at')) {
        tokensRevokedFor.push(p[1]);
        return { affectedRows: 1 };
      }
      if (q.startsWith('UPDATE users SET mfa_secret_enc = NULL')) {
        Object.assign(users[p[0]]!, {
          mfa_secret_enc: null,
          mfa_pending_secret_enc: null,
          mfa_enabled_at: null,
          mfa_last_step: null,
          mfa_recovery_hashes: null,
          mfa_failed_attempts: 0,
          mfa_locked_until: null,
          mfa_opted_out_at: null,
        });
        return { affectedRows: 1 };
      }
      if (q.startsWith('SELECT id, name, mfa_policy FROM tenants')) {
        const t = tenants[p[0]];
        return t ? [{ id: t.id, name: t.name, mfa_policy: t.mfa_policy }] : [];
      }
      if (q.startsWith('SELECT mfa_policy FROM tenants')) {
        const t = tenants[p[0]];
        return t ? [{ mfa_policy: t.mfa_policy }] : [];
      }
      if (q.startsWith('UPDATE tenants SET mfa_policy')) {
        tenants[p[1]]!.mfa_policy = p[0];
        return { affectedRows: 1 };
      }
      if (q.startsWith('SELECT u.id, u.email, u.full_name, u.status, u.mfa_enabled_at')) {
        const tenantId = p[p.length - 1];
        return Object.values(users)
          .filter((u) => ORG_TENANT[u.organization_id] === tenantId)
          .map((u) => ({
            ...u,
            is_platform: (roles[u.id] ?? []).includes('SUPER_ADMIN') ? 1 : 0,
            is_admin: (perms[u.id] ?? []).some((x) => MfaService.isWorkspaceAdmin([x])) ? 1 : 0,
          }));
      }
      if (q.startsWith('SELECT u.id, u.email, u.full_name, u.mfa_enabled_at, u.mfa_opted_out_at FROM users u')) {
        return Object.values(users).filter((u) => (roles[u.id] ?? []).includes('SUPER_ADMIN'));
      }
      throw new Error(`unexpected SQL: ${q.slice(0, 80)}`);
    }),
  } as any;
}

const config = (over: Record<string, unknown> = {}) =>
  ({
    NODE_ENV: 'development',
    MFA_ENCRYPTION_KEY: 'test-mfa-key-test-mfa-key-test-mfa-key',
    PLATFORM_MFA_REQUIRED: false,
    ...over,
  }) as any;

const svc = (over?: Record<string, unknown>) =>
  new MfaService(db(), config(over), audit as any, mailer as any);

const user = (id: number, org: number, over: Row = {}): Row => ({
  id,
  email: `u${id}@x.io`,
  full_name: `User ${id}`,
  organization_id: org,
  status: 'ACTIVE',
  password_hash: 'h',
  mfa_secret_enc: null,
  mfa_pending_secret_enc: null,
  mfa_enabled_at: null,
  mfa_last_step: null,
  mfa_recovery_hashes: null,
  mfa_failed_attempts: 0,
  mfa_locked_until: null,
  ...over,
});
const me = (id: number, over: Row = {}): any => ({
  id,
  email: `u${id}@x.io`,
  fullName: `User ${id}`,
  roles: roles[id] ?? [],
  permissions: perms[id] ?? [],
  organizationId: users[id]!.organization_id,
  tenantId: ORG_TENANT[users[id]!.organization_id],
  scope: (roles[id] ?? []).includes('SUPER_ADMIN') ? 'PLATFORM' : 'TENANT',
  sessionMfa: true,
  ...over,
});
const now = () => totpStep(Date.now());

/** Turns two-step sign-in on for `id` through the real self-service flow. */
async function turnOn(s: any, id: number) {
  const { secret } = await s.startAuthenticator(me(id), undefined, {});
  const r = await s.confirmAuthenticator(me(id), totpAt(secret, now() - 1), {});
  return { secret, recoveryCodes: r.recoveryCodes as string[] };
}

beforeEach(() => {
  vi.clearAllMocks();
  audit = { record: vi.fn() };
  mailer = { send: vi.fn(async () => ({ delivered: true })) };
  tokensRevokedFor = [];
  notices = [];
  settings = {};
  tenants = {
    11: { id: 11, name: 'Acme', subdomain: 'acme', mfa_policy: 'OFF' },
    12: { id: 12, name: 'Globex', subdomain: 'globex', mfa_policy: 'OFF' },
    3: { id: 3, name: 'Techive', subdomain: 'techive', mfa_policy: 'OFF' },
  };
  users = {
    1: user(1, 1), // platform admin
    2: user(2, 21), // acme admin
    3: user(3, 21), // acme member
    4: user(4, 22), // globex admin
  };
  roles = { 1: ['SUPER_ADMIN'], 2: ['TENANT_ADMIN'], 3: ['VIEWER'], 4: ['TENANT_ADMIN'] };
  perms = {
    1: ['users.edit'],
    2: ['users.edit', 'security.reset_mfa'],
    3: ['devices.view'],
    4: ['users.edit'],
  };
});

describe('policy', () => {
  it('platform admins: off by default everywhere; the setting decides; PLATFORM_MFA_REQUIRED locks it on', async () => {
    expect(await svc().platformRequired()).toBe(false); // no setting → off (default)
    expect(await svc({ NODE_ENV: 'production' }).platformRequired()).toBe(false);
    settings.mfa_platform_admins_required = true;
    expect(await svc().platformRequired()).toBe(true);
    expect(await svc({ NODE_ENV: 'production' }).platformRequired()).toBe(true);
    settings.mfa_platform_admins_required = false;
    expect(await svc({ PLATFORM_MFA_REQUIRED: true }).platformRequired()).toBe(true);
    expect(svc({ NODE_ENV: 'production' }).platformLockedByServer()).toBe(false);
  });

  it('an unreadable setting fails closed (required)', async () => {
    const s = svc();
    (s as any).db.query = vi.fn(async () => {
      throw new Error('db down');
    });
    expect(await s.platformRequired()).toBe(true);
  });

  it('workspace policy: ALL → everyone, ADMINS → admins only, OFF → nobody', async () => {
    const s = svc();
    const f = (policy: any, admin: boolean) =>
      s.requirementFor({ isPlatform: false, tenantPolicy: policy, isWorkspaceAdmin: admin });
    expect(await f('ALL', false)).toBe('workspace');
    expect(await f('ADMINS', true)).toBe('workspace');
    expect(await f('ADMINS', false)).toBeNull();
    expect(await f('OFF', true)).toBeNull();
  });
});

describe('self-service', () => {
  it('turn on: pending until confirmed; then encrypted, recovery codes hashed, other sessions signed out, emailed', async () => {
    const s = svc();
    const { secret } = await s.startAuthenticator(me(3), undefined, {});
    expect(users[3]!.mfa_enabled_at).toBeNull();
    expect(users[3]!.mfa_pending_secret_enc).toMatch(/^enc:v1:/);
    await expect(s.confirmAuthenticator(me(3), '000000', {})).rejects.toThrow(BadRequestException);
    const r = await s.confirmAuthenticator(me(3), totpAt(secret, now()), {});
    expect(r.firstTime).toBe(true);
    expect(r.recoveryCodes).toHaveLength(10);
    expect(users[3]!.mfa_enabled_at).toBeTruthy();
    expect(users[3]!.mfa_recovery_hashes).toContain(hashRecoveryCode(r.recoveryCodes![0]!));
    expect(users[3]!.sessions_valid_after).toBeInstanceOf(Date);
    expect(mailer.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'u3@x.io' }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'MFA_ENABLED' }));
  });

  it('replacing the authenticator needs a current code; the old one works until the new one is confirmed', async () => {
    const s = svc();
    const { secret: old } = await turnOn(s, 3);
    await expect(s.startAuthenticator(me(3), undefined, {})).rejects.toThrow(/current code/);
    const { secret: fresh } = await s.startAuthenticator(me(3), totpAt(old, now()), {});
    expect(s.decrypt(users[3]!.mfa_secret_enc)).toBe(old); // still active
    await s.confirmAuthenticator(me(3), totpAt(fresh, now()), {});
    expect(s.decrypt(users[3]!.mfa_secret_enc)).toBe(fresh);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'MFA_AUTHENTICATOR_REPLACED' }),
    );
  });

  it('new recovery codes need an authenticator code (not a recovery code) and replace the old ones', async () => {
    const s = svc();
    const { secret, recoveryCodes } = await turnOn(s, 3);
    await expect(s.regenerateRecoveryCodes(me(3), recoveryCodes[0]!, {})).rejects.toThrow(
      BadRequestException,
    );
    const r = await s.regenerateRecoveryCodes(me(3), totpAt(secret, now()), {});
    expect(r.recoveryCodes).toHaveLength(10);
    expect(users[3]!.mfa_recovery_hashes).not.toContain(hashRecoveryCode(recoveryCodes[1]!));
  });

  it('turn off: needs the password and a code; refused when a policy requires it', async () => {
    const s = svc();
    const { secret } = await turnOn(s, 3);
    await expect(s.disable(me(3), 'wrong', totpAt(secret, now()), {})).rejects.toThrow(/password/);
    tenants[11]!.mfa_policy = 'ALL';
    await expect(s.disable(me(3), 'right-password', totpAt(secret, now()), {})).rejects.toThrow(
      ForbiddenException,
    );
    tenants[11]!.mfa_policy = 'OFF';
    await s.disable(me(3), 'right-password', totpAt(secret, now()), {});
    expect(users[3]!.mfa_enabled_at).toBeNull();
    expect(users[3]!.mfa_secret_enc).toBeNull();
    expect(tokensRevokedFor).toContain(3);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'MFA_DISABLED' }));
  });

  it('a platform admin can turn off their own while it is required: that account opts out', async () => {
    settings.mfa_platform_admins_required = true;
    const s = svc();
    const { secret } = await turnOn(s, 1);
    expect(await s.status(me(1))).toMatchObject({ requiredBy: 'platform', canDisable: true });
    await s.disable(me(1), 'right-password', totpAt(secret, now()), {});
    expect(users[1]!.mfa_enabled_at).toBeNull();
    expect(users[1]!.mfa_opted_out_at).toBeInstanceOf(Date);
    expect(await s.status(me(1))).toMatchObject({
      enabled: false,
      requiredBy: null,
      isPlatform: true,
      optedOut: true,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'MFA_DISABLED',
        description: expect.stringContaining('opted out'),
      }),
    );
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ subject: expect.stringMatching(/turned off/i) }),
    );
    // The opt-out is only theirs: the requirement still holds for other platform admins.
    expect(
      await s.requirementFor({ isPlatform: true, tenantPolicy: 'OFF', isWorkspaceAdmin: false }),
    ).toBe('platform');
  });

  it('turning it on again, or an admin reset, ends the opt-out', async () => {
    settings.mfa_platform_admins_required = true;
    const s = svc();
    const first = await turnOn(s, 1);
    await s.disable(me(1), 'right-password', totpAt(first.secret, now()), {});
    await turnOn(s, 1);
    expect(users[1]!.mfa_opted_out_at).toBeNull();
    expect(await s.status(me(1))).toMatchObject({ requiredBy: 'platform', optedOut: false });
    users[1]!.mfa_opted_out_at = new Date();
    roles[5] = ['SUPER_ADMIN'];
    perms[5] = ['users.edit'];
    users[5] = user(5, 1);
    await s.resetForUser(me(5), 1, 'lost phone', {});
    expect(users[1]!.mfa_opted_out_at).toBeNull();
  });

  it('the opt-out never overrides a workspace policy', async () => {
    tenants[11]!.mfa_policy = 'ALL';
    expect(
      await svc().requirementFor({
        isPlatform: false,
        tenantPolicy: 'ALL',
        isWorkspaceAdmin: false,
        optedOut: true,
      }),
    ).toBe('workspace');
  });

  it(`locks two-step checks after ${MFA_LOCK_THRESHOLD} wrong codes in a row — even the right code is refused`, async () => {
    const s = svc();
    const { secret } = await turnOn(s, 3);
    for (let i = 0; i < MFA_LOCK_THRESHOLD - 1; i++) {
      await expect(s.regenerateRecoveryCodes(me(3), '000000', {})).rejects.toThrow(/not valid/);
    }
    await expect(s.regenerateRecoveryCodes(me(3), '000000', {})).rejects.toThrow(/locked/);
    await expect(s.regenerateRecoveryCodes(me(3), totpAt(secret, now()), {})).rejects.toThrow(
      /locked/,
    );
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'MFA_LOCKED' }));
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ subject: expect.stringMatching(/locked/i) }),
    );
  });

  it('a correct code resets the wrong-code counter', async () => {
    const s = svc();
    const { secret } = await turnOn(s, 3);
    await expect(s.regenerateRecoveryCodes(me(3), '000000', {})).rejects.toThrow();
    expect(users[3]!.mfa_failed_attempts).toBe(1);
    await s.regenerateRecoveryCodes(me(3), totpAt(secret, now()), {});
    expect(users[3]!.mfa_failed_attempts).toBe(0);
  });

  it('status reports requirement, recovery codes left and the low-codes warning', async () => {
    const s = svc();
    tenants[11]!.mfa_policy = 'ADMINS';
    expect(await s.status(me(2))).toMatchObject({ enabled: false, requiredBy: 'workspace' });
    expect(await s.status(me(3))).toMatchObject({ enabled: false, requiredBy: null });
    await turnOn(s, 3);
    users[3]!.mfa_recovery_hashes = JSON.stringify(['a', 'b']);
    expect(await s.status(me(3))).toMatchObject({
      enabled: true,
      canDisable: true,
      recoveryCodesLeft: 2,
      recoveryCodesLow: true,
    });
  });
});

describe('notification bell events', () => {
  const kinds = () => notices.map((n) => n[1]);

  it('turning on, replacing, new codes and turning off each leave an event for the owner', async () => {
    const s = svc();
    const ctx = { ip: '203.0.113.9', userAgent: 'UA' };
    const meFam = () => me(3, { sessionFamilyId: 44 });
    const { secret } = await s.startAuthenticator(meFam(), undefined, ctx);
    await s.confirmAuthenticator(meFam(), totpAt(secret, now() - 1), ctx);
    await s.regenerateRecoveryCodes(meFam(), totpAt(secret, now()), ctx);
    await s.disable(meFam(), 'right-password', totpAt(secret, now() + 1), ctx);
    expect(kinds()).toEqual(['MFA_ENABLED', 'MFA_RECOVERY_CODES_REGENERATED', 'MFA_DISABLED']);
    for (const n of notices) {
      expect(n[0]).toBe(3); // the owner
      expect(n[3]).toBe('203.0.113.9');
      expect(n[6]).toBe(44); // made from this sign-in
    }
  });

  it('an admin reset is marked as by an administrator, without the admin’s IP or browser', async () => {
    const s = svc();
    await turnOn(s, 3);
    notices = [];
    await s.resetForUser(me(2), 3, 'lost phone, verified by call', {
      ip: '198.51.100.2',
      userAgent: 'admin-browser',
    });
    expect(notices).toHaveLength(1);
    const [userId, kind, , ip, ua, byAdmin] = notices[0]!;
    expect([userId, kind, ip, ua, byAdmin]).toEqual([3, 'MFA_RESET', null, null, 1]);
  });

  it('wrong-code lockout leaves an event', async () => {
    const s = svc();
    const { secret } = await turnOn(s, 3);
    notices = [];
    for (let i = 0; i < MFA_LOCK_THRESHOLD; i++) {
      await s.checkOrFail(users[3] as any, '000000', {}, 'test').catch(() => undefined);
    }
    expect(kinds()).toContain('MFA_LOCKED');
    void secret;
  });
});

describe('administration', () => {
  it('reset: needs the admin’s own two-step session (step-up)', async () => {
    await expect(
      svc().resetForUser(me(2, { sessionMfa: false }), 3, 'lost phone', {}),
    ).rejects.toThrow(/two-step/);
  });

  it('reset: clears it, signs the member out everywhere, audits with the reason, emails them', async () => {
    const s = svc();
    await turnOn(s, 3);
    await s.resetForUser(me(2), 3, 'lost phone, verified by call', {});
    expect(users[3]!.mfa_enabled_at).toBeNull();
    expect(users[3]!.sessions_valid_after).toBeInstanceOf(Date);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'MFA_RESET',
        tenantId: 11,
        description: expect.stringContaining('lost phone, verified by call'),
      }),
    );
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'u3@x.io', subject: expect.stringMatching(/reset/) }),
    );
  });

  it('reset: another tenant’s user is 404; a platform admin is 404 for a tenant admin; self is refused', async () => {
    const s = svc();
    await expect(s.resetForUser(me(2), 4, 'reason here', {})).rejects.toThrow(NotFoundException);
    users[5] = user(5, 21);
    roles[5] = ['SUPER_ADMIN'];
    await expect(s.resetForUser(me(2), 5, 'reason here', {})).rejects.toThrow(NotFoundException);
    await expect(s.resetForUser(me(2), 2, 'reason here', {})).rejects.toThrow(/My account/);
    await expect(s.resetForUser(me(2), 3, 'x', {})).rejects.toThrow(/reason/);
  });

  it('workspace policy: step-up required, audited with before/after, members listed with status', async () => {
    const s = svc();
    await expect(s.setWorkspacePolicy(me(2, { sessionMfa: false }), 'ALL', {})).rejects.toThrow(
      ForbiddenException,
    );
    const out = await s.setWorkspacePolicy(me(2), 'ADMINS', {});
    expect(tenants[11]!.mfa_policy).toBe('ADMINS');
    expect(out.policy).toBe('ADMINS');
    expect(out.members.map((m: any) => [m.id, m.isAdmin, m.required])).toEqual(
      expect.arrayContaining([
        [2, true, true],
        [3, false, false],
      ]),
    );
    expect(out.stats).toMatchObject({ members: 2, requiredNotSetUp: 1 });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'MFA_POLICY_CHANGED',
        beforeState: { mfaPolicy: 'OFF' },
        afterState: { mfaPolicy: 'ADMINS' },
      }),
    );
  });

  it('platform requirement: platform-only, step-up, and cannot be switched off when the server locks it', async () => {
    await expect(svc().getPlatformSecurity(me(2))).rejects.toThrow(ForbiddenException);
    const off = await svc().setPlatformRequired(me(1), false, {});
    expect(off.required).toBe(false);
    users[1]!.mfa_opted_out_at = new Date();
    expect((await svc().getPlatformSecurity(me(1))).admins).toEqual([
      expect.objectContaining({ id: 1, optedOut: true }),
    ]);
    await expect(
      svc({ PLATFORM_MFA_REQUIRED: true }).setPlatformRequired(me(1), false, {}),
    ).rejects.toThrow(/server configuration/);
    // Production alone no longer locks it: the setting decides there too.
    expect((await svc({ NODE_ENV: 'production' }).setPlatformRequired(me(1), false, {})).required).toBe(
      false,
    );
    await expect(svc().setPlatformRequired(me(1, { sessionMfa: false }), true, {})).rejects.toThrow(
      ForbiddenException,
    );
  });
});
