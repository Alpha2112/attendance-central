/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import { FakeSessions } from './helpers/fake-sessions.js';

/**
 * Server-side sign-out (migration 043). Every token must match a live
 * auth_sessions row; signing out ends the whole sign-in (the central host and
 * every workspace it opened) but not the user's other sign-ins; tokens from
 * before sessions existed are refused; password changes end other sign-ins.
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

const { AuthService, encodeHandoffContext, decodeHandoffContext } =
  await import('../modules/auth/auth.service.js');
const { SessionsService, revokeUserSessions, deviceKey } =
  await import('../modules/auth/sessions.service.js');
const { deviceLabel } = await import('../modules/auth/device-label.js');
const { signJwt } = await import('../modules/auth/jwt.util.js');

const config = { JWT_SECRET: 'test-secret', JWT_EXPIRES_IN_SECONDS: 3600 } as any;
const audit = { record: vi.fn() } as any;
const USER = {
  id: 7,
  email: 'dana@acme.example',
  full_name: 'Dana',
  password_hash: 'h',
  status: 'ACTIVE',
  email_verified_at: new Date(),
  organization_id: 3,
};

/** Single-use ticket store standing in for TokensService. */
function fakeTokens() {
  const store = new Map<string, { userId: number; context: string | null }>();
  let n = 0;
  return {
    store,
    issue: vi.fn(async (userId: number, _type: string, context: string | null = null) => {
      const raw = `T${++n}`;
      store.set(raw, { userId, context });
      return raw;
    }),
    consumeWithContext: vi.fn(async (_type: string, raw: string) => {
      const t = store.get(raw);
      store.delete(raw);
      return t ?? null;
    }),
  };
}

function svc() {
  const sessions = new FakeSessions();
  const tokens = fakeTokens();
  const db = {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('FROM organizations o JOIN tenants')) {
        return [{ subdomain: 'acme', mfa_policy: 'OFF' }];
      }
      return [];
    }),
  } as any;
  const s = new AuthService(db, config, audit, tokens as any, undefined, sessions as any);
  (s as any).users = {
    findByEmail: vi.fn(async (e: string) => (e === USER.email ? USER : null)),
    findById: vi.fn(async (id: number) => (id === USER.id ? USER : null)),
    getRoles: vi.fn(async () => [{ code: 'TENANT_ADMIN' }]),
    getPermissionCodes: vi.fn(async () => []),
    touchLastLogin: vi.fn(),
    update: vi.fn(),
  };
  vi.spyOn((s as any).mfa, 'platformRequired').mockResolvedValue(false);
  vi.spyOn(s, 'loadAuthUser').mockImplementation(
    async (id: number) =>
      ({
        id,
        email: USER.email,
        fullName: 'Dana',
        roles: ['TENANT_ADMIN'],
        permissions: [],
        scope: 'TENANT',
        tenantId: 9,
        tenantSubdomain: 'acme',
      }) as any,
  );
  return { s, sessions, tokens };
}

const claims = (t: string) => JSON.parse(Buffer.from(t.split('.')[1]!, 'base64').toString());

/** Signs in on the central host, then hands off to the workspace. */
async function signInAndHandoff(s: any) {
  const central: any = await s.login(USER.email, 'pw');
  const me = await s.authenticate(central.token);
  const { ticket } = await s.issueHandoff(me);
  const workspace = await s.exchangeHandoff(ticket);
  return { central: central.token as string, workspace: workspace.token as string };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.verifyPassword.mockResolvedValue(true);
  h.hashPassword.mockResolvedValue('new-hash');
});

describe('every session is recorded on the server', () => {
  it('sign-in opens a session and its token carries the session id', async () => {
    const { s, sessions } = svc();
    const r: any = await s.login(USER.email, 'pw');
    const sid = claims(r.token).sid;
    expect(sid).toMatch(/^sid/);
    expect(sessions.bySid(sid)).toMatchObject({ userId: 7, familyId: null, revokedAt: null });
    expect((await s.authenticate(r.token))?.sessionId).toBe(sid);
  });

  it('refuses a token without a session id (issued before sessions existed)', async () => {
    const { s } = svc();
    const legacy = signJwt({ sub: 7, email: USER.email }, 'test-secret', 60);
    expect(await s.authenticate(legacy)).toBeNull();
  });

  it('refuses a session id that is unknown or belongs to someone else', async () => {
    const { s, sessions } = svc();
    const other = sessions.seed(99);
    expect(
      await s.authenticate(signJwt({ sub: 7, email: 'x', sid: 'nope' }, 'test-secret', 60)),
    ).toBeNull();
    expect(
      await s.authenticate(signJwt({ sub: 7, email: 'x', sid: other }, 'test-secret', 60)),
    ).toBeNull();
  });

  it('fails closed when the session store cannot be read', async () => {
    const { s, sessions } = svc();
    const r: any = await s.login(USER.email, 'pw');
    vi.spyOn(sessions, 'validate').mockRejectedValue(new Error('db down'));
    expect(await s.authenticate(r.token)).toBeNull();
  });
});

describe('sign-out ends the whole sign-in, on every host', () => {
  it('signing out in the workspace also ends the central-host session (the reported bug)', async () => {
    const { s } = svc();
    const { central, workspace } = await signInAndHandoff(s);
    expect(claims(workspace).sid).not.toBe(claims(central).sid);

    const inWorkspace = await s.authenticate(workspace);
    await s.logout(inWorkspace);

    expect(await s.authenticate(workspace)).toBeNull();
    expect(await s.authenticate(central)).toBeNull();
  });

  it('signing out on the central host also ends the workspace session', async () => {
    const { s } = svc();
    const { central, workspace } = await signInAndHandoff(s);
    await s.logout(await s.authenticate(central));
    expect(await s.authenticate(workspace)).toBeNull();
  });

  it('another sign-in (another device) stays signed in', async () => {
    const { s } = svc();
    const laptop = await signInAndHandoff(s);
    const phone = await signInAndHandoff(s);
    await s.logout(await s.authenticate(laptop.workspace));
    expect(await s.authenticate(phone.workspace)).not.toBeNull();
    expect(await s.authenticate(phone.central)).not.toBeNull();
  });

  it('a handoff ticket from a sign-in that has since ended is refused', async () => {
    const { s } = svc();
    const central: any = await s.login(USER.email, 'pw');
    const me = await s.authenticate(central.token);
    const { ticket } = await s.issueHandoff(me);
    await s.logout(me);
    await expect(s.exchangeHandoff(ticket)).rejects.toThrow(UnauthorizedException);
  });

  it('sign out everywhere ends every sign-in of the account', async () => {
    const { s } = svc();
    const a = await signInAndHandoff(s);
    const b = await signInAndHandoff(s);
    const ended = await s.logoutAll(await s.authenticate(a.workspace));
    expect(ended).toBe(4);
    for (const t of [a.central, a.workspace, b.central, b.workspace]) {
      expect(await s.authenticate(t)).toBeNull();
    }
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'LOGOUT_ALL' }));
  });
});

describe('password changes end other sign-ins', () => {
  it('changing my password keeps this sign-in and ends the others', async () => {
    const { s } = svc();
    const mine = await signInAndHandoff(s);
    const other = await signInAndHandoff(s);
    const me = await s.authenticate(mine.workspace);
    await s.changePassword(7, 'old', 'new-password-1', {}, me.sessionFamilyId);
    expect(await s.authenticate(mine.workspace)).not.toBeNull();
    expect(await s.authenticate(mine.central)).not.toBeNull();
    expect(await s.authenticate(other.workspace)).toBeNull();
    expect(await s.authenticate(other.central)).toBeNull();
  });

  it('a wrong current password changes nothing and ends nothing', async () => {
    const { s } = svc();
    const other = await signInAndHandoff(s);
    h.verifyPassword.mockResolvedValue(false);
    await expect(s.changePassword(7, 'bad', 'new-password-1')).rejects.toThrow();
    expect(await s.authenticate(other.workspace)).not.toBeNull();
  });
});

describe('Your sessions: list and end sign-ins', () => {
  it('lists one entry per sign-in, with its workspaces, and marks this one', async () => {
    const { s } = svc();
    const laptop = await signInAndHandoff(s);
    await signInAndHandoff(s);
    const me = await s.authenticate(laptop.workspace);
    const list = await s.listSignIns(me);
    expect(list).toHaveLength(2);
    expect(list.filter((x: any) => x.current)).toEqual([
      expect.objectContaining({ id: me.sessionFamilyId }),
    ]);
    expect(list[0].workspaces).toEqual(['tenant:acme']);
  });

  it('ending another sign-in signs that device out everywhere, this one stays', async () => {
    const { s } = svc();
    const laptop = await signInAndHandoff(s);
    const phone = await signInAndHandoff(s);
    const me = await s.authenticate(laptop.workspace);
    const phoneMe = await s.authenticate(phone.central);
    expect(await s.endSignIn(me, phoneMe.sessionFamilyId)).toBe(true);
    expect(await s.authenticate(phone.central)).toBeNull();
    expect(await s.authenticate(phone.workspace)).toBeNull();
    expect(await s.authenticate(laptop.workspace)).not.toBeNull();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'SESSION_ENDED' }));
  });

  it("cannot end another user's sign-in (reported as not found, nothing ended)", async () => {
    const { s, sessions } = svc();
    const mine = await signInAndHandoff(s);
    const otherSid = sessions.seed(99);
    const otherFamily = sessions.bySid(otherSid)!.id;
    const me = await s.authenticate(mine.central);
    expect(await s.endSignIn(me, otherFamily)).toBe(false);
    expect(sessions.bySid(otherSid)!.revokedAt).toBeNull();
    expect(await s.endSignIn(me, 999_999)).toBe(false);
  });

  it('sign out of other sign-ins keeps this one (both hosts) and ends the rest', async () => {
    const { s } = svc();
    const laptop = await signInAndHandoff(s);
    const phone = await signInAndHandoff(s);
    const ended = await s.logoutOthers(await s.authenticate(laptop.workspace));
    expect(ended).toBe(2);
    expect(await s.authenticate(laptop.central)).not.toBeNull();
    expect(await s.authenticate(laptop.workspace)).not.toBeNull();
    expect(await s.authenticate(phone.central)).toBeNull();
    expect(await s.authenticate(phone.workspace)).toBeNull();
  });

  it('never ends everything when the caller has no sign-in id', async () => {
    const { s, sessions } = svc();
    await signInAndHandoff(s);
    expect(await s.logoutOthers({ id: 7, roles: [], sessionFamilyId: null } as any)).toBe(0);
    expect(sessions.rows.every((r) => r.revokedAt === null)).toBe(true);
  });
});

describe('new sign-in notice', () => {
  const CHROME_131 =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const CHROME_132 = CHROME_131.replace('131.0.0.0', '132.0.6834.83');
  const IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const withNotify = () => {
    const out = svc();
    const notify = vi.spyOn((out.s as any).mfa, 'notify').mockImplementation(() => undefined);
    return { ...out, notify };
  };
  const newDeviceAudits = () =>
    audit.record.mock.calls.filter((c: any[]) => c[0]?.action === 'NEW_DEVICE_SIGN_IN');

  it('is not sent for the first sign-in on record (no history to compare with)', async () => {
    const { s, notify } = withNotify();
    await s.login(USER.email, 'pw', { userAgent: CHROME_131 });
    expect(notify).not.toHaveBeenCalled();
    expect(newDeviceAudits()).toHaveLength(0);
  });

  it('is not sent for a known device, even after a browser update', async () => {
    const { s, notify } = withNotify();
    await s.login(USER.email, 'pw', { userAgent: CHROME_131 });
    await s.login(USER.email, 'pw', { userAgent: CHROME_132 });
    expect(notify).not.toHaveBeenCalled();
  });

  it('is emailed + audited for a device the account has not used, and the sign-in is marked', async () => {
    const { s, notify, sessions } = withNotify();
    await s.login(USER.email, 'pw', { userAgent: CHROME_131 });
    const r: any = await s.login(USER.email, 'pw', { userAgent: IPHONE, ip: '198.51.100.7' });
    expect(notify).toHaveBeenCalledTimes(1);
    const [to, subject, line] = notify.mock.calls[0] as any[];
    expect(to.email).toBe(USER.email);
    expect(subject).toBe('New sign-in to your account');
    expect(line).toContain('Safari on iOS');
    expect(line).toContain('198.51.100.7');
    expect(line).not.toMatch(/eyJ|sid/); // never a token or session id
    expect(newDeviceAudits()).toHaveLength(1);
    expect(sessions.bySid(claims(r.token).sid)?.newDevice).toBe(true);
    // The same new device again is now known.
    await s.login(USER.email, 'pw', { userAgent: IPHONE });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('a workspace handoff never triggers it', async () => {
    const { s, notify } = withNotify();
    await s.login(USER.email, 'pw', { userAgent: CHROME_131 });
    const central: any = await s.login(USER.email, 'pw', { userAgent: CHROME_131 });
    const { ticket } = await s.issueHandoff(await s.authenticate(central.token));
    await s.exchangeHandoff(ticket, { userAgent: IPHONE });
    expect(notify).not.toHaveBeenCalled();
  });

  it('a failed lookup sends nothing and never blocks the sign-in', async () => {
    const { s, notify, sessions } = withNotify();
    vi.spyOn(sessions, 'deviceHistory').mockRejectedValue(new Error('db down'));
    const r: any = await s.login(USER.email, 'pw', { userAgent: IPHONE });
    expect(r.token).toBeTruthy();
    expect(notify).not.toHaveBeenCalled();
  });

  it('deviceKey ignores versions; deviceLabel names the device', () => {
    expect(deviceKey(CHROME_131)).toBe(deviceKey(CHROME_132));
    expect(deviceKey(CHROME_131)).not.toBe(deviceKey(IPHONE));
    expect(deviceLabel(CHROME_131)).toBe('Chrome on Windows');
    expect(deviceLabel(IPHONE)).toBe('Safari on iOS');
    expect(deviceLabel(null)).toBe('an unknown browser or app');
  });
});

describe('notification bell: security notices', () => {
  const PC =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0.0.0 Mobile Safari/537.36';
  const setup = (seenAt: Date | null) => {
    const out = svc();
    vi.spyOn((out.s as any).mfa, 'notify').mockImplementation(() => undefined);
    (out.s as any).db.query = vi.fn(async (sql: string) =>
      sql.includes('security_notices_seen_at FROM users')
        ? [{ security_notices_seen_at: seenAt }]
        : sql.includes('FROM organizations o JOIN tenants')
          ? [{ subdomain: 'acme', mfa_policy: 'OFF' }]
          : [],
    );
    return out;
  };

  it('lists new-device sign-ins as unread until the bell is opened', async () => {
    const { s } = setup(null);
    const pc: any = await s.login(USER.email, 'pw', { userAgent: PC });
    await s.login(USER.email, 'pw', { userAgent: PHONE });
    const me = await s.authenticate(pc.token);
    const out = await s.securityNotices(me);
    expect(out.unread).toBe(1);
    expect(out.data[0]).toMatchObject({ kind: 'NEW_DEVICE_SIGN_IN', active: true, unread: true });
    expect(out.data[0].userAgent).toContain('Android');
  });

  it('never lists the sign-in that is asking (that is the user themself)', async () => {
    const { s } = setup(null);
    await s.login(USER.email, 'pw', { userAgent: PC });
    const phone: any = await s.login(USER.email, 'pw', { userAgent: PHONE });
    const out = await s.securityNotices(await s.authenticate(phone.token));
    expect(out.data).toHaveLength(0);
    expect(out.unread).toBe(0);
  });

  it('notices older than the last opening are read; an ended sign-in shows as not active', async () => {
    const { s } = setup(new Date(Date.now() + 60_000));
    const pc: any = await s.login(USER.email, 'pw', { userAgent: PC });
    const phone: any = await s.login(USER.email, 'pw', { userAgent: PHONE });
    await s.logout(await s.authenticate(phone.token));
    const out = await s.securityNotices(await s.authenticate(pc.token));
    expect(out.unread).toBe(0);
    expect(out.data[0]).toMatchObject({ unread: false, active: false });
  });

  it('opening the bell stamps only this user', async () => {
    const { s } = setup(null);
    const pc: any = await s.login(USER.email, 'pw', { userAgent: PC });
    await s.markSecurityNoticesSeen(await s.authenticate(pc.token));
    const db = (s as any).db.query;
    const call = db.mock.calls.find((c: any[]) =>
      String(c[0]).includes('SET security_notices_seen_at'),
    );
    expect(call[1]).toEqual([7]);
  });
});

describe('notification bell: password and two-step events', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 18, 9, min));
  const eventRow = (over: Record<string, unknown>) => ({
    id: 1,
    kind: 'PASSWORD_CHANGED',
    detail: null,
    ip_address: '203.0.113.5',
    user_agent: 'UA',
    by_admin: 0,
    actor_family_id: null,
    created_at: at(5),
    ...over,
  });
  const setup = (events: unknown[], seenAt: Date | null = null) => {
    const out = svc();
    vi.spyOn((out.s as any).mfa, 'notify').mockImplementation(() => undefined);
    const inserts: any[] = [];
    (out.s as any).db.query = vi.fn(async (sql: string, p: any[]) => {
      if (sql.includes('FROM security_notices')) return events;
      if (sql.includes('INSERT INTO security_notices')) {
        inserts.push(p);
        return { affectedRows: 1 };
      }
      if (sql.includes('security_notices_seen_at FROM users'))
        return [{ security_notices_seen_at: seenAt }];
      if (sql.includes('FROM organizations o JOIN tenants'))
        return [{ subdomain: 'acme', mfa_policy: 'OFF' }];
      return [];
    });
    return { ...out, inserts };
  };

  it('a change made from this browser is listed but not unread; one from elsewhere is unread', async () => {
    const { s } = setup([]);
    const r: any = await s.login(USER.email, 'pw');
    const me = await s.authenticate(r.token);
    (s as any).db.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM security_notices'))
        return [
          eventRow({ id: 2, kind: 'MFA_DISABLED', actor_family_id: 999, created_at: at(6) }),
          eventRow({ id: 1, actor_family_id: me.sessionFamilyId }),
        ];
      if (sql.includes('security_notices_seen_at FROM users'))
        return [{ security_notices_seen_at: null }];
      return [];
    });
    const out = await s.securityNotices(me);
    expect(out.data.map((n: any) => [n.kind, n.unread])).toEqual([
      ['MFA_DISABLED', true],
      ['PASSWORD_CHANGED', false],
    ]);
    expect(out.unread).toBe(1);
    expect(out.data[0]).toMatchObject({ key: 'event-2', title: 'Two-step sign-in was turned off' });
    expect(out.data.some((n: any) => 'actorFamilyId' in n)).toBe(false); // internal only
  });

  it('changing the password records an event tied to this sign-in', async () => {
    const { s, inserts } = setup([]);
    const r: any = await s.login(USER.email, 'pw');
    const me = await s.authenticate(r.token);
    await s.changePassword(7, 'old', 'New-password#1', { ip: '203.0.113.7' }, me.sessionFamilyId);
    await new Promise((res) => setTimeout(res, 0));
    expect(inserts).toContainEqual([
      7,
      'PASSWORD_CHANGED',
      null,
      '203.0.113.7',
      null,
      0,
      me.sessionFamilyId,
    ]);
  });

  it('a two-step change that re-issues the session moves its events to the new sign-in', async () => {
    const { s } = setup([]);
    const r: any = await s.login(USER.email, 'pw');
    const me = await s.authenticate(r.token);
    const next: any = await s.reissueSession(me, { mfa: true });
    const adopt = (s as any).db.query.mock.calls.find((c: any[]) =>
      String(c[0]).startsWith('UPDATE security_notices SET actor_family_id'),
    );
    expect(adopt[1]).toEqual([next.user.sessionFamilyId, 7, me.sessionFamilyId]);
  });
});

describe('handoff ticket context', () => {
  it('carries workspace, two-step and the sign-in id, and still reads older tickets', () => {
    expect(encodeHandoffContext('tenant:acme', true, 42)).toBe('tenant:acme|mfa|f42');
    expect(decodeHandoffContext('tenant:acme|mfa|f42')).toEqual({
      ws: 'tenant:acme',
      mfa: true,
      familyId: 42,
    });
    expect(decodeHandoffContext('admin|f7')).toEqual({ ws: 'admin', mfa: false, familyId: 7 });
    expect(decodeHandoffContext('tenant:acme|mfa')).toEqual({
      ws: 'tenant:acme',
      mfa: true,
      familyId: null,
    });
    expect(decodeHandoffContext('tenant:acme')).toMatchObject({ familyId: null });
    expect(encodeHandoffContext('admin', false, null)).toBe('admin');
  });

  it('fits user_tokens.context (100) with the longest subdomain', () => {
    const ctx = encodeHandoffContext(`tenant:${'a'.repeat(63)}`, true, 9_007_199_254)!;
    expect(ctx.length).toBeLessThanOrEqual(100);
  });
});

describe('SessionsService (SQL)', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 5,
    family_id: null,
    user_id: 7,
    revoked_at: null,
    expires_at: new Date(Date.now() + 60_000),
    last_seen_at: new Date(),
    ...over,
  });
  const dbWith = (rows: unknown[]) => ({ query: vi.fn(async () => rows) }) as any;

  it('validates a live session and returns its sign-in (family) id', async () => {
    const svc = new SessionsService(dbWith([row({ id: 9, family_id: 5 })]));
    expect(await svc.validate('abc', 7)).toEqual({ id: 9, sid: 'abc', familyId: 5 });
    const root = new SessionsService(dbWith([row()]));
    expect(await root.validate('abc', 7)).toMatchObject({ familyId: 5 });
  });

  it('refuses revoked, expired, other-user and missing sessions', async () => {
    expect(
      await new SessionsService(dbWith([row({ revoked_at: new Date() })])).validate('a', 7),
    ).toBeNull();
    expect(
      await new SessionsService(dbWith([row({ expires_at: new Date(Date.now() - 1) })])).validate(
        'a',
        7,
      ),
    ).toBeNull();
    expect(await new SessionsService(dbWith([row()])).validate('a', 8)).toBeNull();
    expect(await new SessionsService(dbWith([])).validate('a', 7)).toBeNull();
    expect(await new SessionsService(dbWith([row()])).validate('x'.repeat(40), 7)).toBeNull();
  });

  it('refreshes last_seen_at at most once a minute', async () => {
    const fresh = dbWith([row({ last_seen_at: new Date() })]);
    await new SessionsService(fresh).validate('a', 7);
    expect(fresh.query).toHaveBeenCalledTimes(1);
    const stale = dbWith([row({ last_seen_at: new Date(Date.now() - 120_000) })]);
    await new SessionsService(stale).validate('a', 7);
    expect(stale.query).toHaveBeenCalledTimes(2);
    expect(stale.query.mock.calls[1][0]).toContain('UPDATE auth_sessions SET last_seen_at');
  });

  it('will not join a sign-in that has ended (no row is created)', async () => {
    const db = dbWith([]);
    expect(
      await new SessionsService(db).create({ userId: 7, expiresInSeconds: 60, familyId: 3 }),
    ).toBeNull();
    expect(db.query).toHaveBeenCalledTimes(1); // the lookup only, no INSERT
  });

  it('creates a random 22-character session id', async () => {
    const db = { query: vi.fn(async () => ({ insertId: 11 })) } as any;
    const out = await new SessionsService(db).create({ userId: 7, expiresInSeconds: 60 });
    expect(out).toMatchObject({ id: 11, familyId: 11 });
    expect(out!.sid).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('listSignIns groups by sign-in, reads only this user, keeps orphans', async () => {
    const t = (m: number) => new Date(Date.UTC(2026, 11, 18, 8, m));
    const base = { mfa: 0, ip_address: null, user_agent: null, expires_at: t(59) };
    const db = {
      query: vi.fn(async () => [
        {
          ...base,
          id: 12,
          family_id: 10,
          workspace: 'tenant:acme',
          created_at: t(2),
          last_seen_at: t(30),
        },
        {
          ...base,
          id: 11,
          family_id: null,
          workspace: null,
          ip_address: '10.0.0.2',
          created_at: t(1),
          last_seen_at: t(5),
        },
        {
          ...base,
          id: 10,
          family_id: null,
          workspace: null,
          ip_address: '10.0.0.1',
          created_at: t(0),
          last_seen_at: t(1),
        },
        // root 20 expired, its workspace session is still live
        {
          ...base,
          id: 21,
          family_id: 20,
          workspace: 'tenant:acme',
          created_at: t(3),
          last_seen_at: t(4),
        },
      ]),
    } as any;
    const list = await new SessionsService(db).listSignIns(7);
    expect(db.query.mock.calls[0][0]).toMatch(/WHERE user_id = \? AND revoked_at IS NULL/);
    expect(db.query.mock.calls[0][1]).toEqual([7]);
    expect(list.map((x) => x.id)).toEqual([10, 11, 20]); // most recently active first
    expect(list[0]).toMatchObject({ ip: '10.0.0.1', workspaces: ['tenant:acme'] });
    expect(list[0].lastSeenAt).toBe(t(30).toISOString());
  });

  it('deviceHistory reads only this user: first / known / new', async () => {
    const ua = (x: string | null) => ({ user_agent: x });
    const hist = async (rows: unknown[], agent: string | null) => {
      const db = dbWith(rows);
      const out = await new SessionsService(db).deviceHistory(7, agent);
      expect(db.query.mock.calls[0][1]).toEqual([7]);
      return out;
    };
    expect(await hist([], 'Firefox/133.0')).toBe('first');
    expect(await hist([ua('Firefox/132.0')], 'Firefox/133.0')).toBe('known');
    expect(await hist([ua('Firefox/132.0')], 'Chrome/131.0')).toBe('new');
    expect(await hist([ua(null)], null)).toBe('known');
  });

  it('records the new-device flag on the session row', async () => {
    const db = { query: vi.fn(async () => ({ insertId: 3 })) } as any;
    await new SessionsService(db).create({ userId: 7, expiresInSeconds: 60, newDevice: true });
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('new_device');
    expect(params[7]).toBe(1);
  });

  it('listNewDeviceSignIns reads only this user, roots only, capped', async () => {
    const db = dbWith([
      {
        id: 4,
        ip_address: '1.2.3.4',
        user_agent: 'x',
        created_at: new Date(),
        revoked_at: null,
        expires_at: new Date(Date.now() + 1000),
      },
      {
        id: 3,
        ip_address: null,
        user_agent: 'y',
        created_at: new Date(),
        revoked_at: new Date(),
        expires_at: new Date(Date.now() + 1000),
      },
    ]);
    const out = await new SessionsService(db).listNewDeviceSignIns(7, 5000);
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toMatch(/user_id = \? AND new_device = 1 AND family_id IS NULL/);
    expect(sql).toContain('LIMIT 100');
    expect(params).toEqual([7]);
    expect(out.map((n) => n.active)).toEqual([true, false]);
  });

  it('revokeUserSessions scopes to the user and can spare one sign-in', async () => {
    const db = { query: vi.fn(async () => ({ affectedRows: 3 })) } as any;
    expect(await revokeUserSessions(db, 7, 'PASSWORD_RESET')).toBe(3);
    expect(db.query.mock.calls[0][1]).toEqual(['PASSWORD_RESET', 7]);
    // Remembered devices are forgotten with the sessions — all of them, even
    // when one sign-in is spared.
    expect(db.query.mock.calls[1][0]).toContain('UPDATE trusted_devices');
    expect(db.query.mock.calls[1][1]).toEqual(['PASSWORD_RESET', 7]);
    await revokeUserSessions(db, 7, 'PASSWORD_CHANGED', 5);
    expect(db.query.mock.calls[2][0]).toContain('family_id <> ?');
    expect(db.query.mock.calls[2][1]).toEqual(['PASSWORD_CHANGED', 7, 5, 5]);
    expect(db.query.mock.calls[3][0]).toContain('UPDATE trusted_devices');
    expect(db.query.mock.calls[3][1]).toEqual(['PASSWORD_CHANGED', 7]);
  });
});

describe('sliding sessions', () => {
  const DAY = 86_400_000;

  it('a sign-in token lives for the idle limit (30 min by default)', async () => {
    const { s } = svc();
    const r: any = await s.login(USER.email, 'pw');
    const c = claims(r.token);
    expect(c.exp - c.iat).toBe(1800);
    expect(r.expiresIn).toBe(1800);
  });

  it('refresh renews the same session: new token, same sid / workspace / two-step', async () => {
    const { s, sessions } = svc();
    const { workspace } = await signInAndHandoff(s);
    const me = await s.authenticate(workspace);
    const row = sessions.bySid(claims(workspace).sid)!;
    row.expiresAt = Date.now() + 60_000; // nearly idle
    const r = await s.refreshSession(me);
    const c = claims(r.token);
    expect(c.sid).toBe(claims(workspace).sid);
    expect(c.ws).toBe(claims(workspace).ws);
    expect(r.expiresIn).toBeGreaterThan(1790);
    expect(row.expiresAt).toBeGreaterThan(Date.now() + 1790_000);
    expect((await s.authenticate(r.token))?.sessionId).toBe(c.sid);
  });

  it("refreshing a workspace session keeps its sign-in alive too (so switching still works)", async () => {
    const { s, sessions } = svc();
    const { central, workspace } = await signInAndHandoff(s);
    const root = sessions.bySid(claims(central).sid)!;
    root.expiresAt = Date.now() + 60_000;
    await s.refreshSession(await s.authenticate(workspace));
    expect(root.expiresAt).toBeGreaterThan(Date.now() + 1790_000);
  });

  it('never past the maximum lifetime (7 days from the sign-in), then refused', async () => {
    const { s, sessions } = svc();
    const r: any = await s.login(USER.email, 'pw');
    const me = await s.authenticate(r.token);
    const row = sessions.bySid(claims(r.token).sid)!;
    row.createdAt = Date.now() - 7 * DAY + 600_000; // 10 min left of the 7 days
    const renewed = await s.refreshSession(me);
    expect(renewed.expiresIn).toBeLessThanOrEqual(600);
    expect(Date.parse(renewed.maxExpiresAt)).toBeLessThanOrEqual(Date.now() + 600_000);
    row.createdAt = Date.now() - 7 * DAY - 1000;
    await expect(s.refreshSession(me)).rejects.toThrow(UnauthorizedException);
  });

  it('an ended session cannot be renewed', async () => {
    const { s } = svc();
    const r: any = await s.login(USER.email, 'pw');
    const me = await s.authenticate(r.token);
    await s.logout(me);
    await expect(s.refreshSession(me)).rejects.toThrow(UnauthorizedException);
  });

  it('SQL: renew caps at the sign-in + max, never shortens, updates only live rows of the user', async () => {
    const signedIn = new Date(Date.now() - 1000);
    const db = {
      query: vi.fn(async (sql: string) =>
        sql.startsWith('SELECT')
          ? [{ id: 5, family_id: 2, signed_in_at: signedIn }]
          : { affectedRows: 2 },
      ),
    } as any;
    const r = await new SessionsService(db).renew('sid-x', 7, 1800, 604800);
    expect(r!.maxExpiresAt.getTime()).toBe(signedIn.getTime() + 604800_000);
    const [sql, p] = db.query.mock.calls[1];
    expect(sql).toContain('GREATEST(expires_at, ?)');
    expect(sql).toContain('revoked_at IS NULL AND expires_at > NOW(6)');
    expect(p.slice(1)).toEqual([7, 5, 2]);
    const capped = {
      query: vi.fn(async () => [{ id: 5, family_id: null, signed_in_at: new Date(0) }]),
    } as any;
    expect(await new SessionsService(capped).renew('sid-x', 7, 1800, 604800)).toBeNull();
    expect(capped.query).toHaveBeenCalledTimes(1);
  });

  it('SQL: a workspace session ends no later than its sign-in + max', async () => {
    const db = {
      query: vi.fn(async (sql: string) =>
        sql.startsWith('SELECT')
          ? [{ id: 2, created_at: new Date(Date.now() - 604800_000 + 60_000) }]
          : { insertId: 9 },
      ),
    } as any;
    const out = await new SessionsService(db).create({
      userId: 7,
      expiresInSeconds: 1800,
      maxLifetimeSeconds: 604800,
      familyId: 2,
    });
    expect(out!.expiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
    const old = {
      query: vi.fn(async () => [{ id: 2, created_at: new Date(0) }]),
    } as any;
    expect(
      await new SessionsService(old).create({
        userId: 7,
        expiresInSeconds: 1800,
        maxLifetimeSeconds: 604800,
        familyId: 2,
      }),
    ).toBeNull();
  });
});
