import {
  Injectable,
  Inject,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  DatabaseClient,
  UserRepository,
  OrganizationRepository,
  hashPassword,
  verifyPassword,
  type UserEntity,
} from '@attendance/database';
import { randomBytes } from 'node:crypto';
import type { AppConfig } from '@attendance/config';
import { CONFIG_TOKEN } from '../config/config.module.js';
import { signJwt, verifyJwt } from './jwt.util.js';
import { type AuthUser, PLATFORM_ROLE } from './auth.types.js';
import { AuditService } from '../audit/audit.service.js';
import { TokensService, TOKEN_TTL_MS } from '../tokens/tokens.service.js';
import { generateRecoveryCodes, hashRecoveryCode, verifyTotp } from './totp.js';
import { MfaService, normalizePolicy, type MfaPolicy } from './mfa.service.js';
import { deviceLabel } from './device-label.js';
import {
  adoptSecurityNotices,
  listSecurityNotices,
  recordSecurityNotice,
} from './security-notices.js';
import { SessionsService, type DeviceHistory } from './sessions.service.js';
import { TrustedDevicesService, type TrustedDeviceMatch } from './trusted-devices.js';

/** Where a user should land after a central sign-in (Phase C handoff). */
export interface HandoffDestination {
  kind: 'admin' | 'tenant' | 'legacy';
  subdomain: string | null;
}

/**
 * A requested workspace-switch target (Workspace Switcher). Optional on the
 * handoff: when omitted, the caller's DEFAULT destination is used (login flow).
 * Always authorized server-side — never trusted as proof of access.
 */
export interface HandoffTarget {
  kind: 'admin' | 'tenant';
  subdomain?: string;
}

export interface AuthContext {
  ip?: string | null;
  userAgent?: string | null;
  correlationId?: string | null;
  /**
   * The workspace whose sign-in page was used, from the dashboard proxy's
   * `x-workspace-kind` / `x-workspace-subdomain` headers. Absent on the central
   * sign-in (auth / landing / localhost), which accepts every account.
   */
  workspaceKind?: 'tenant' | 'admin' | null;
  workspaceSubdomain?: string | null;
  /**
   * "Remember this device" secrets this browser holds (from the proxy's
   * `x-device-trust` header, read from an HttpOnly cookie). Only a secret
   * remembered by the signing-in account counts.
   */
  deviceTrust?: string[];
}

/** Sign-in options from the form. */
export interface SignInOptions {
  /** Remember this browser for TRUSTED_DEVICE_DAYS after this sign-in. */
  remember?: boolean;
}

/**
 * A real scrypt hash of a random throwaway value, made once per process and
 * used to give unknown emails the same password-check cost as real accounts.
 */
let dummyHash: Promise<string> | null = null;
function dummyPasswordHash(): Promise<string> {
  if (!dummyHash) dummyHash = hashPassword(randomBytes(32).toString('base64url'));
  return dummyHash;
}

/** Who may sign in on a workspace's own login page. */
export function mayUseWorkspaceLogin(
  account: { isPlatform: boolean; tenantSubdomain: string | null },
  ctx: Pick<AuthContext, 'workspaceKind' | 'workspaceSubdomain'>,
): boolean {
  // A tenant's page accepts only that tenant's own members — never a platform
  // admin, never another tenant's user.
  if (ctx.workspaceKind === 'tenant') {
    const sub = (ctx.workspaceSubdomain || '').trim().toLowerCase();
    return !!sub && !account.isPlatform && (account.tenantSubdomain || '').toLowerCase() === sub;
  }
  // The administration page accepts platform admins only.
  if (ctx.workspaceKind === 'admin') return account.isPlatform;
  return true; // central sign-in: everyone, then routed to their workspace
}

@Injectable()
export class AuthService {
  private readonly users: UserRepository;
  private readonly orgs: OrganizationRepository;

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(TokensService) private readonly tokens: TokensService,
    @Optional() @Inject(MfaService) mfa?: MfaService,
    @Optional() @Inject(SessionsService) sessions?: SessionsService,
    @Optional() @Inject(TrustedDevicesService) trusted?: TrustedDevicesService,
  ) {
    this.users = new UserRepository(this.db);
    this.orgs = new OrganizationRepository(this.db);
    this.mfa = mfa ?? new MfaService(this.db, this.config, this.audit);
    this.sessions = sessions ?? new SessionsService(this.db);
    this.trusted = trusted ?? new TrustedDevicesService(this.db);
  }

  private readonly mfa: MfaService;
  private readonly sessions: SessionsService;
  private readonly trusted: TrustedDevicesService;

  /**
   * Records the server-side session and signs its token. `familyId` joins an
   * existing sign-in (handoff); when that sign-in has ended, fails closed.
   */
  private async openSession(
    user: { id: number; email: string },
    opts: {
      ws?: string | null;
      mfa: boolean;
      familyId?: number | null;
      ctx?: AuthContext;
      newDevice?: boolean;
    },
  ): Promise<{ token: string; sessionId: string; familyId: number; expiresIn: number }> {
    const session = await this.sessions.create({
      userId: user.id,
      expiresInSeconds: this.idleSeconds(),
      maxLifetimeSeconds: this.maxLifetimeSeconds(),
      familyId: opts.familyId ?? null,
      workspace: opts.ws ?? null,
      mfa: opts.mfa,
      ip: opts.ctx?.ip ?? null,
      userAgent: opts.ctx?.userAgent ?? null,
      newDevice: opts.newDevice ?? false,
    });
    if (!session) {
      throw new UnauthorizedException('This sign-in has ended. Please sign in again.');
    }
    // The token lives exactly as long as its session (a workspace session of
    // a sign-in near its maximum lifetime gets a shorter one).
    const expiresIn = session.expiresAt
      ? Math.max(
          1,
          Math.min(this.idleSeconds(), Math.round((session.expiresAt.getTime() - Date.now()) / 1000)),
        )
      : this.idleSeconds();
    const token = signJwt(
      {
        sub: user.id,
        email: user.email,
        ws: opts.ws ?? null,
        ...(opts.mfa ? { mfa: true } : {}),
        sid: session.sid,
      },
      this.config.JWT_SECRET,
      expiresIn,
    );
    return { token, sessionId: session.sid, familyId: session.familyId, expiresIn };
  }

  /** Sliding sessions: signed out after this long without activity. */
  private idleSeconds(): number {
    const v = Number(this.config.SESSION_IDLE_TIMEOUT_SECONDS);
    return Number.isFinite(v) && v >= 60 ? v : 1800;
  }

  /** …and never longer than this after the sign-in. */
  private maxLifetimeSeconds(): number {
    const v = Number(this.config.SESSION_MAX_LIFETIME_SECONDS);
    return Number.isFinite(v) && v >= 300 ? v : 7 * 24 * 60 * 60;
  }

  /**
   * Sliding renewal (POST /auth/refresh): the dashboard calls this while the
   * user is active. The session (and its sign-in) now ends idleSeconds from
   * now, capped at the sign-in + maxLifetimeSeconds; a fresh token for the
   * same session is returned (same sid, workspace and two-step state). A
   * session that has ended, or reached the maximum, is refused (401).
   */
  public async refreshSession(user: AuthUser): Promise<{
    token: string;
    expiresIn: number;
    expiresAt: string;
    maxExpiresAt: string;
  }> {
    if (!user.sessionId) throw new UnauthorizedException('This sign-in has ended.');
    const renewed = await this.sessions.renew(
      user.sessionId,
      user.id,
      this.idleSeconds(),
      this.maxLifetimeSeconds(),
    );
    if (!renewed) {
      throw new UnauthorizedException('This sign-in has ended. Please sign in again.');
    }
    const expiresIn = Math.max(
      1,
      Math.min(this.idleSeconds(), Math.round((renewed.expiresAt.getTime() - Date.now()) / 1000)),
    );
    const token = signJwt(
      {
        sub: user.id,
        email: user.email,
        ws: user.sessionWorkspace ?? null,
        ...(user.sessionMfa ? { mfa: true } : {}),
        sid: user.sessionId,
      },
      this.config.JWT_SECRET,
      expiresIn,
    );
    return {
      token,
      expiresIn,
      expiresAt: renewed.expiresAt.toISOString(),
      maxExpiresAt: renewed.maxExpiresAt.toISOString(),
    };
  }

  /**
   * Validates credentials. Returns a signed session — or, for a platform admin,
   * a two-step challenge (enroll an authenticator first, or enter its code);
   * the session is only issued by mfaVerify / mfaEnrollConfirm.
   */
  public async login(
    email: string,
    password: string,
    ctx: AuthContext = {},
    opts: SignInOptions = {},
  ): Promise<LoginResult> {
    const normalizedEmail = (email || '').trim().toLowerCase();
    const user = await this.users.findByEmail(normalizedEmail);
    // Always run a verification to reduce user-enumeration timing differences.
    // The workspace-membership lookup runs alongside it for every existing
    // account, so a correct password refused on the wrong page takes the same
    // path (and about the same time) as a wrong password.
    // An unknown email does the same work (a full scrypt check against a dummy
    // hash + the same lookups), so response time does not reveal which emails
    // have accounts.
    const [ok, account] = user
      ? await Promise.all([
          verifyPassword(password, user.password_hash),
          this.workspaceAccountOf(user.id, user.organization_id),
        ])
      : await Promise.all([
          dummyPasswordHash()
            .then((h) => verifyPassword(password, h))
            .then(() => false),
          this.workspaceAccountOf(0, null).then(() => null),
        ]);
    if (user && ok && account && !mayUseWorkspaceLogin(account, ctx)) {
      // Same answer as a wrong password: the page neither confirms the account
      // nor says what kind it is. The real reason goes to the audit log only.
      this.audit.record({
        actorType: 'USER',
        actorId: String(user.id),
        actorName: user.full_name,
        action: 'LOGIN_FAILED',
        module: 'Authentication',
        description: `Login refused — "${normalizedEmail}" may not sign in on the ${
          ctx.workspaceKind === 'admin'
            ? 'administration workspace'
            : `"${ctx.workspaceSubdomain ?? ''}" workspace`
        } sign-in page.`,
        resourceType: 'auth',
        resourceId: ctx.workspaceKind === 'admin' ? 'admin' : (ctx.workspaceSubdomain ?? null),
        status: 'FAILED',
        ipAddress: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        correlationId: ctx.correlationId ?? null,
      });
      throw new UnauthorizedException('Invalid email or password.');
    }
    if (!user || !ok) {
      this.audit.record({
        actorType: user ? 'USER' : 'ANONYMOUS',
        actorId: user ? String(user.id) : normalizedEmail || 'unknown',
        actorName: user ? user.full_name : normalizedEmail,
        action: 'LOGIN_FAILED',
        module: 'Authentication',
        description: `Failed login attempt for "${normalizedEmail}".`,
        resourceType: 'auth',
        status: 'FAILED',
        ipAddress: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        correlationId: ctx.correlationId ?? null,
      });
      throw new UnauthorizedException('Invalid email or password.');
    }
    if (String(user.status).toUpperCase() !== 'ACTIVE') {
      this.audit.record({
        actorType: 'USER',
        actorId: String(user.id),
        actorName: user.full_name,
        action: 'LOGIN_BLOCKED',
        module: 'Authentication',
        description: `Login blocked — account "${normalizedEmail}" is deactivated.`,
        resourceType: 'auth',
        status: 'UNAUTHORIZED',
        ipAddress: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        correlationId: ctx.correlationId ?? null,
      });
      throw new ForbiddenException('This account is deactivated. Contact an administrator.');
    }
    // Phase 2: block sign-in until the email is verified (pre-existing accounts
    // were grandfathered as verified by migration 017).
    if (user.email_verified_at == null) {
      this.audit.record({
        actorType: 'USER',
        actorId: String(user.id),
        actorName: user.full_name,
        action: 'LOGIN_BLOCKED',
        module: 'Authentication',
        description: `Login blocked — email not verified for "${normalizedEmail}".`,
        resourceType: 'auth',
        status: 'UNAUTHORIZED',
        ipAddress: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        correlationId: ctx.correlationId ?? null,
      });
      throw new ForbiddenException(
        'Please verify your email before signing in. Check your inbox or request a new link.',
      );
    }

    // Two-step sign-in: always for an account that has it on; otherwise when
    // the platform (platform admins) or the workspace policy requires it — the
    // account then sets up an authenticator before it gets a session.
    const requiredBy = account
      ? await this.mfa.requirementFor({
          isPlatform: account.isPlatform,
          tenantPolicy: account.tenantPolicy,
          isWorkspaceAdmin: account.isWorkspaceAdmin,
          optedOut: !!user.mfa_opted_out_at,
        })
      : null;
    // A remembered device skips the code — only when it was remembered after
    // passing two-step on this account. An account that still has to set up
    // its authenticator always does so.
    const trust = await this.trustOf(user.id, ctx);
    if (user.mfa_enabled_at && trust?.withMfa) {
      return this.finishLogin(user, ctx, true, 'remembered device', { trust });
    }
    if (user.mfa_enabled_at || requiredBy) {
      const challenge = await this.tokens.issue(user.id, 'MFA_CHALLENGE');
      return {
        mfaRequired: user.mfa_enabled_at ? 'verify' : 'enroll',
        challenge,
        expiresIn: Math.floor(TOKEN_TTL_MS.MFA_CHALLENGE / 1000),
      };
    }
    return this.finishLogin(user, ctx, false, undefined, { trust, remember: opts.remember });
  }

  /** Issues the session for a fully authenticated sign-in and audits it. */
  private async finishLogin(
    user: { id: number; email: string },
    ctx: AuthContext,
    mfa: boolean,
    how?: string,
    opts: { trust?: TrustedDeviceMatch | null; remember?: boolean } = {},
  ): Promise<LoginSession> {
    await this.users.touchLastLogin(user.id);
    const authUser = await this.loadAuthUser(user.id);
    if (!authUser) throw new UnauthorizedException('Account could not be loaded.');
    // A remembered device is a known device, whatever its browser says.
    const device: DeviceHistory = opts.trust ? 'known' : await this.deviceHistoryOf(user.id, ctx);
    const { token, sessionId, familyId, expiresIn } = await this.openSession(user, {
      mfa,
      ctx,
      newDevice: device === 'new',
    });
    if (device === 'new') this.noticeNewDevice(authUser, ctx);
    authUser.sessionMfa = mfa;
    authUser.sessionId = sessionId;
    authUser.sessionFamilyId = familyId;
    // Remember this browser when asked — unless it already is (a device
    // remembered without two-step is remembered again after passing it).
    const trust = opts.trust ?? null;
    const deviceTrust =
      opts.remember && (!trust || (mfa && !trust.withMfa))
        ? await this.rememberDevice(authUser, ctx, mfa)
        : undefined;
    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: authUser.fullName,
      actorRole: authUser.roles[0] ?? null,
      action: 'LOGIN',
      module: 'Authentication',
      description: `User "${authUser.email}" signed in${how ? ` (${how})` : ''}.`,
      resourceType: 'auth',
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
    return {
      token,
      expiresIn,
      user: authUser,
      ...(deviceTrust ? { deviceTrust } : {}),
    };
  }

  /**
   * The account's live remembered device among the secrets this browser holds.
   * A lookup failure counts as "not remembered" (the code is asked), never as
   * remembered.
   */
  private async trustOf(userId: number, ctx: AuthContext): Promise<TrustedDeviceMatch | null> {
    if (!ctx.deviceTrust?.length) return null;
    try {
      return await this.trusted.match(userId, ctx.deviceTrust);
    } catch {
      return null;
    }
  }

  /**
   * Remembers this browser; returns the secret for the proxy to put in an
   * HttpOnly cookie. A failure only means it is not remembered — the sign-in
   * itself already succeeded.
   */
  private async rememberDevice(
    user: AuthUser,
    ctx: AuthContext,
    withMfa: boolean,
  ): Promise<{ token: string; expiresAt: string } | undefined> {
    try {
      const trust = await this.trusted.remember({
        userId: user.id,
        withMfa,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
      });
      this.recordSessionAudit(
        user,
        'DEVICE_REMEMBERED',
        `User "${user.email}" chose to remember ${deviceLabel(ctx.userAgent)} until ${trust.expiresAt.slice(0, 10)}${
          withMfa ? ' (two-step code skipped there until then)' : ''
        }.`,
        ctx,
      );
      return trust;
    } catch {
      return undefined;
    }
  }

  /** "Your sessions": the user's remembered devices; marks this browser's. */
  public listTrustedDevices(user: AuthUser, ctx: AuthContext = {}) {
    return this.trusted.list(user.id, ctx.deviceTrust ?? []);
  }

  /** Forgets one of the user's remembered devices (false → 404). */
  public async forgetTrustedDevice(
    user: AuthUser,
    id: number,
    ctx: AuthContext = {},
  ): Promise<boolean> {
    const ok = await this.trusted.forget(user.id, id);
    if (ok) {
      this.recordSessionAudit(
        user,
        'DEVICE_FORGOTTEN',
        `User "${user.email}" forgot a remembered device.`,
        ctx,
      );
    }
    return ok;
  }

  /** Forgets all of the user's remembered devices. */
  public async forgetAllTrustedDevices(user: AuthUser, ctx: AuthContext = {}): Promise<number> {
    const n = await this.trusted.forgetAll(user.id);
    if (n) {
      this.recordSessionAudit(
        user,
        'DEVICE_FORGOTTEN',
        `User "${user.email}" forgot all remembered devices (${n}).`,
        ctx,
      );
    }
    return n;
  }

  /**
   * Whether this sign-in is from a device the account has not used before.
   * Only decides whether to send a notice, so a lookup failure is treated as
   * "known" (no notice) and never blocks the sign-in.
   */
  private async deviceHistoryOf(userId: number, ctx: AuthContext): Promise<DeviceHistory> {
    try {
      return await this.sessions.deviceHistory(userId, ctx.userAgent ?? null);
    } catch {
      return 'known';
    }
  }

  /** Emails the owner (and audits) a sign-in from a new device. Never blocks. */
  private noticeNewDevice(user: AuthUser, ctx: AuthContext): void {
    const device = deviceLabel(ctx.userAgent);
    const from = ctx.ip ? ` (IP address ${ctx.ip})` : '';
    this.mfa.notify(
      { email: user.email, full_name: user.fullName },
      'New sign-in to your account',
      `Your account was just signed in from ${device}${from}. If this was you, there is nothing to do. ` +
        'If it was not you, open "Your sessions" from the account menu, end that sign-in, and change your password.',
    );
    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      actorRole: user.roles[0] ?? null,
      action: 'NEW_DEVICE_SIGN_IN',
      module: 'Authentication',
      description: `User "${user.email}" signed in from a new device (${device}); the owner was notified.`,
      resourceType: 'auth',
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
  }

  // --------------------------------------------------------------------------
  // Two-step verification (TOTP) for platform admins
  // --------------------------------------------------------------------------

  /** The live challenge + its (still active) user, or 401. Never consumes it. */
  private async loadMfaChallenge(challenge: string) {
    const c = await this.tokens.peek('MFA_CHALLENGE', (challenge || '').trim());
    const user = c ? await this.users.findById(c.userId) : null;
    if (!c || !user || String(user.status).toUpperCase() !== 'ACTIVE') {
      throw new UnauthorizedException('This sign-in has expired. Please sign in again.');
    }
    return { c, user };
  }

  /**
   * A wrong code at sign-in counts twice: against this challenge (dies after
   * MFA_MAX_ATTEMPTS) and against the account (locks after MFA_LOCK_THRESHOLD in
   * a row, across sign-ins — so new challenges cannot be farmed for guesses).
   */
  private async mfaFailed(
    c: { id: number },
    user: UserEntity,
    ctx: AuthContext,
    message: string,
  ): Promise<never> {
    const locked = await this.mfa.recordFailure(user, ctx, 'sign-in');
    const left = await this.tokens.recordFailedAttempt(c.id, MFA_MAX_ATTEMPTS);
    if (locked) {
      await this.tokens.consumeById(c.id);
      this.mfa.assertNotLocked({ mfa_locked_until: new Date(Date.now() + 60_000) });
    }
    throw new UnauthorizedException(
      left === 0 ? 'Too many wrong codes. Please sign in again.' : message,
    );
  }

  /** Enrollment step 1: a fresh secret for the authenticator app (not active yet). */
  public async mfaEnrollStart(challenge: string): Promise<{ secret: string; otpauthUri: string }> {
    const { user } = await this.loadMfaChallenge(challenge);
    if (user.mfa_enabled_at) {
      throw new BadRequestException('Two-step verification is already set up for this account.');
    }
    const setup = this.mfa.newSetup(user.email);
    await this.db.query(
      'UPDATE users SET mfa_secret_enc = ? WHERE id = ? AND mfa_enabled_at IS NULL',
      [setup.enc, user.id],
    );
    return { secret: setup.secret, otpauthUri: setup.otpauthUri };
  }

  /** Enrollment step 2: a valid code activates it, returns recovery codes + the session. */
  public async mfaEnrollConfirm(
    challenge: string,
    code: string,
    ctx: AuthContext = {},
    opts: SignInOptions = {},
  ): Promise<LoginSession & { recoveryCodes: string[] }> {
    const { c, user } = await this.loadMfaChallenge(challenge);
    if (user.mfa_enabled_at) {
      throw new BadRequestException('Two-step verification is already set up for this account.');
    }
    this.mfa.assertNotLocked(user);
    const secret = this.mfa.decrypt(user.mfa_secret_enc);
    if (!secret) throw new BadRequestException('Start the authenticator setup first.');
    const step = verifyTotp(secret, code, null);
    if (step == null) {
      return this.mfaFailed(
        c,
        user,
        ctx,
        'That code is not valid. Check that the time on your phone is correct and try again.',
      );
    }
    if (!(await this.tokens.consumeById(c.id))) {
      throw new UnauthorizedException('This sign-in has expired. Please sign in again.');
    }
    const recoveryCodes = generateRecoveryCodes();
    await this.db.query(
      `UPDATE users SET mfa_enabled_at = ?, mfa_last_step = ?, mfa_recovery_hashes = ?,
              mfa_failed_attempts = 0, mfa_locked_until = NULL, mfa_opted_out_at = NULL
        WHERE id = ? AND mfa_enabled_at IS NULL`,
      [new Date(), step, JSON.stringify(recoveryCodes.map(hashRecoveryCode)), user.id],
    );
    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.full_name,
      action: 'MFA_ENABLED',
      module: 'Authentication',
      description: `Two-step verification set up for "${user.email}".`,
      resourceType: 'auth',
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
    this.mfa.notify(
      user,
      'Two-step sign-in is on',
      'Two-step sign-in was set up for your account. You will need a code from your authenticator app each time you sign in.',
    );
    const session = await this.finishLogin(user, ctx, true, 'two-step verification set up', {
      remember: opts.remember,
    });
    return { ...session, recoveryCodes };
  }

  /** Sign-in step 2: an authenticator code (or a one-time recovery code). */
  public async mfaVerify(
    challenge: string,
    code: string,
    ctx: AuthContext = {},
    opts: SignInOptions = {},
  ): Promise<LoginSession> {
    const { c, user } = await this.loadMfaChallenge(challenge);
    if (!user.mfa_enabled_at) {
      throw new BadRequestException('Two-step verification is not set up for this account.');
    }
    this.mfa.assertNotLocked(user);
    const ok = await this.mfa.checkCode(user, code, ctx, true);
    if (!ok) {
      return this.mfaFailed(
        c,
        user,
        ctx,
        'That code is not valid. Try the current code from your authenticator app.',
      );
    }
    if (!(await this.tokens.consumeById(c.id))) {
      throw new UnauthorizedException('This sign-in has expired. Please sign in again.');
    }
    await this.mfa.recordSuccess(user.id);
    return this.finishLogin(
      user,
      ctx,
      true,
      ok.method === 'recovery' ? `recovery code; ${ok.recoveryLeft} left` : 'two-step verification',
      // Signing in on this browser may already be trusted (remembered without
      // two-step): it is then remembered again, now with two-step.
      { trust: await this.trustOf(user.id, ctx), remember: opts.remember },
    );
  }

  /**
   * A fresh two-step-verified session for the signed-in user after changing
   * their own two-step sign-in (their other sessions were just signed out).
   */
  public async reissueSession(
    me: AuthUser,
    opts: { mfa: boolean },
    ctx: AuthContext = {},
  ): Promise<{ token: string; expiresIn: number; user: AuthUser }> {
    const user = await this.loadAuthUser(me.id);
    if (!user) throw new UnauthorizedException('Account could not be loaded.');
    // Every earlier session was just ended, so this is a new sign-in (root).
    const { token, sessionId, familyId, expiresIn } = await this.openSession(me, {
      ws: me.sessionWorkspace ?? null,
      mfa: opts.mfa,
      ctx,
    });
    user.sessionMfa = opts.mfa;
    user.sessionWorkspace = me.sessionWorkspace ?? null;
    user.sessionId = sessionId;
    user.sessionFamilyId = familyId;
    // The change that ended the old sign-in is this browser's own doing.
    if (me.sessionFamilyId) {
      await adoptSecurityNotices(this.db, me.id, me.sessionFamilyId, familyId);
    }
    return { token, expiresIn, user };
  }

  /**
   * The facts the workspace sign-in rule needs: platform role, and the home
   * tenant's subdomain. Read straight from the user's own roles/org (never the
   * impersonation-adjusted principal), and fine for inactive accounts too.
   */
  private async workspaceAccountOf(
    userId: number,
    organizationId: number | null | undefined,
  ): Promise<{
    isPlatform: boolean;
    tenantSubdomain: string | null;
    tenantPolicy: MfaPolicy;
    isWorkspaceAdmin: boolean;
  }> {
    const [roles, permissions, rows] = await Promise.all([
      this.users.getRoles(userId),
      this.users.getPermissionCodes(userId),
      this.db.query(
        `SELECT t.subdomain, t.mfa_policy FROM organizations o JOIN tenants t ON t.id = o.tenant_id
          WHERE o.id = ? LIMIT 1`,
        [Number(organizationId) || 1],
      ) as Promise<Array<{ subdomain: string | null; mfa_policy?: string | null }>>,
    ]);
    return {
      isPlatform: roles.some((r) => r.code === PLATFORM_ROLE),
      tenantSubdomain: rows[0]?.subdomain ?? null,
      tenantPolicy: normalizePolicy(rows[0]?.mfa_policy),
      isWorkspaceAdmin: MfaService.isWorkspaceAdmin(permissions ?? []),
    };
  }

  /**
   * Signs out this sign-in on the server: the session of this request and every
   * session opened from the same sign-in (central host + workspaces) are ended,
   * so their tokens are refused from now on. Other devices stay signed in.
   */
  public async logout(user: AuthUser, ctx: AuthContext = {}): Promise<void> {
    if (user.sessionFamilyId) {
      await this.sessions.revokeFamily(user.sessionFamilyId, user.id, 'LOGOUT');
    }
    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      actorRole: user.roles[0] ?? null,
      action: 'LOGOUT',
      module: 'Authentication',
      description: `User "${user.email}" signed out.`,
      resourceType: 'auth',
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
  }

  /** Signs out every sign-in of this account, on every device. */
  public async logoutAll(user: AuthUser, ctx: AuthContext = {}): Promise<number> {
    const ended = await this.sessions.revokeAllForUser(user.id, 'LOGOUT_ALL');
    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      actorRole: user.roles[0] ?? null,
      action: 'LOGOUT_ALL',
      module: 'Authentication',
      description: `User "${user.email}" signed out on all devices (${ended} session${ended === 1 ? '' : 's'} ended).`,
      resourceType: 'auth',
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
    return ended;
  }

  /** The user's live sign-ins for the "Your sessions" page; marks this one. */
  public async listSignIns(user: AuthUser) {
    const list = await this.sessions.listSignIns(user.id);
    return list.map((s) => ({ ...s, current: s.id === user.sessionFamilyId }));
  }

  /**
   * Security notices for the notification bell: sign-ins from new devices,
   * except the one making this request (that is the user themself). A notice
   * is unread when it is newer than the last time the bell was opened.
   */
  public async securityNotices(user: AuthUser) {
    const [list, events, seenRows] = await Promise.all([
      this.sessions.listNewDeviceSignIns(user.id),
      listSecurityNotices(this.db, user.id),
      this.db.query('SELECT security_notices_seen_at FROM users WHERE id = ? LIMIT 1', [
        user.id,
      ]) as Promise<Array<{ security_notices_seen_at: Date | string | null }>>,
    ]);
    const seenAt = seenRows[0]?.security_notices_seen_at;
    const seenMs = seenAt ? new Date(seenAt).getTime() : 0;
    const isNew = (at: string) => new Date(at).getTime() > seenMs;
    const signIns = list
      .filter((n) => n.id !== user.sessionFamilyId)
      .map((n) => ({
        ...n,
        key: `signin-${n.id}`,
        kind: 'NEW_DEVICE_SIGN_IN' as const,
        title: 'New sign-in',
        detail: null,
        byAdmin: false,
        unread: isNew(n.at),
      }));
    const changes = events.map(({ actorFamilyId, ...e }) => ({
      ...e,
      key: `event-${e.id}`,
      active: null,
      // A change made from this very sign-in is not news to this browser.
      unread: isNew(e.at) && !(actorFamilyId != null && actorFamilyId === user.sessionFamilyId),
    }));
    const data = [...signIns, ...changes].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 20);
    return { data, unread: data.filter((n) => n.unread).length };
  }

  /** The bell was opened: everything up to now is read. */
  public async markSecurityNoticesSeen(user: AuthUser): Promise<void> {
    await this.db.query('UPDATE users SET security_notices_seen_at = NOW(6) WHERE id = ?', [
      user.id,
    ]);
  }

  /**
   * Ends one of the user's own sign-ins. Unknown ids and other users' ids both
   * return false (→ 404) so nothing is revealed about other accounts.
   */
  public async endSignIn(user: AuthUser, familyId: number, ctx: AuthContext = {}) {
    const ended = await this.sessions.revokeFamily(familyId, user.id, 'ENDED_BY_USER');
    if (ended === 0) return false;
    this.recordSessionAudit(
      user,
      'SESSION_ENDED',
      `User "${user.email}" ended one of their sign-ins (${ended} session${ended === 1 ? '' : 's'}).`,
      ctx,
    );
    return true;
  }

  /** Ends every sign-in of the user except this one. */
  public async logoutOthers(user: AuthUser, ctx: AuthContext = {}): Promise<number> {
    if (!user.sessionFamilyId) return 0; // never end everything by accident
    const ended = await this.sessions.revokeAllForUser(
      user.id,
      'LOGOUT_OTHERS',
      user.sessionFamilyId,
    );
    this.recordSessionAudit(
      user,
      'LOGOUT_OTHERS',
      `User "${user.email}" signed out of their other sign-ins (${ended} session${ended === 1 ? '' : 's'} ended).`,
      ctx,
    );
    return ended;
  }

  private recordSessionAudit(
    user: AuthUser,
    action: string,
    description: string,
    ctx: AuthContext,
  ): void {
    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      actorRole: user.roles[0] ?? null,
      action,
      module: 'Authentication',
      description,
      resourceType: 'auth',
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
  }

  /** Verifies a bearer token and loads the fresh principal (roles/permissions live). */
  public async authenticate(token: string): Promise<AuthUser | null> {
    const payload = verifyJwt(token, this.config.JWT_SECRET);
    if (!payload) return null;
    // Every session must be live on the server (migration 043). Tokens without
    // a session id predate it and are refused: everyone signs in once more.
    // An unreadable session store also refuses (fails closed).
    if (typeof payload.sid !== 'string' || !payload.sid) return null;
    let session: Awaited<ReturnType<SessionsService['validate']>>;
    try {
      session = await this.sessions.validate(payload.sid, payload.sub);
    } catch {
      return null;
    }
    if (!session) return null;
    const user = await this.loadAuthUser(payload.sub);
    if (!user) return null;
    user.sessionWorkspace = typeof payload.ws === 'string' ? payload.ws : null;
    user.sessionMfa = payload.mfa === true;
    user.sessionId = session.sid;
    user.sessionFamilyId = session.familyId;
    // Signed out everywhere (two-step reset / turned off): older sessions die.
    // Second precision, so the session issued in the same request survives.
    if (
      user.sessionsValidAfter != null &&
      payload.iat < Math.floor(user.sessionsValidAfter / 1000)
    ) {
      return null;
    }
    // A platform admin's session must have passed two-step verification
    // (fails closed: older password-only sessions are refused → sign in again),
    // unless that admin opted out by turning off their own two-step.
    if (
      user.roles.includes(PLATFORM_ROLE) &&
      !user.sessionMfa &&
      !user.mfaOptedOut &&
      (await this.mfa.platformRequired())
    ) {
      return null;
    }
    return user;
  }

  /**
   * Builds the AuthUser (roles + permissions + tenant context) from the database.
   * Tenant context is resolved here on every request, not carried in the JWT, so
   * existing sessions become tenant-scoped without needing to re-login.
   */
  public async loadAuthUser(userId: number): Promise<AuthUser | null> {
    const user = await this.users.findById(userId);
    if (!user) return null;
    if (String(user.status).toUpperCase() !== 'ACTIVE') return null;
    const [roles, permissions] = await Promise.all([
      this.users.getRoles(userId),
      this.users.getPermissionCodes(userId),
    ]);
    const roleCodes = roles.map((r) => r.code);

    // Resolve the tenant that owns the user's organization (the isolation
    // boundary). Super admins operate at PLATFORM scope and bypass isolation.
    const organizationId = Number(user.organization_id) || 1;
    const org = await this.orgs.findById(organizationId);
    const tenantId = org?.tenant_id != null ? Number(org.tenant_id) : null;
    const scope = roleCodes.includes(PLATFORM_ROLE) ? 'PLATFORM' : 'TENANT';

    // The tenant's workspace subdomain, used for host-match checks (Phase C).
    let tenantSubdomain: string | null = null;
    if (tenantId != null) {
      const trows = (await this.db.query('SELECT subdomain FROM tenants WHERE id = ? LIMIT 1', [
        tenantId,
      ])) as Array<{ subdomain: string | null }>;
      tenantSubdomain = trows[0]?.subdomain ?? null;
    }

    const principal: AuthUser = {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      status: user.status,
      mustChangePassword: user.must_change_password === 1,
      roles: roleCodes,
      permissions,
      organizationId,
      tenantId,
      tenantSubdomain,
      scope,
      impersonation: null,
      sessionsValidAfter: user.sessions_valid_after
        ? new Date(user.sessions_valid_after).getTime()
        : null,
      mfaOptedOut: !!user.mfa_opted_out_at,
    };

    // Phase 6: only platform admins can impersonate, so the extra lookup is
    // confined to them. An active session rebinds the principal to the target
    // tenant (reusing all Phase 1 isolation for reads); writes are blocked by
    // ImpersonationReadOnlyGuard. Identity (id/email) stays the admin's.
    if (scope === 'PLATFORM') {
      const imp = await this.resolveImpersonation(user.id);
      if (imp) {
        principal.scope = 'TENANT';
        principal.tenantId = imp.tenantId;
        principal.organizationId = imp.organizationId ?? organizationId;
        principal.impersonation = {
          sessionId: imp.sessionId,
          tenantId: imp.tenantId,
          tenantName: imp.tenantName,
          adminUserId: user.id,
          expiresAt: imp.expiresAt,
        };
      }
    }

    return principal;
  }

  /**
   * Returns the platform admin's active, unexpired impersonation session (if
   * any), resolving a representative organization for the target tenant so that
   * organization-scoped reads confine correctly. Expired rows are ignored.
   */
  private async resolveImpersonation(adminUserId: number): Promise<{
    sessionId: number;
    tenantId: number;
    tenantName: string | null;
    organizationId: number | null;
    expiresAt: string;
  } | null> {
    try {
      const rows = (await this.db.query(
        `SELECT s.id, s.tenant_id, s.expires_at, t.name AS tenant_name,
                (SELECT o.id FROM organizations o WHERE o.tenant_id = s.tenant_id ORDER BY o.id ASC LIMIT 1) AS org_id
           FROM impersonation_sessions s
           JOIN tenants t ON t.id = s.tenant_id
          WHERE s.admin_user_id = ? AND s.status = 'ACTIVE' AND s.expires_at > NOW(6)
          ORDER BY s.id DESC LIMIT 1`,
        [adminUserId],
      )) as Array<{
        id: number;
        tenant_id: number;
        expires_at: string | Date;
        tenant_name: string | null;
        org_id: number | null;
      }>;
      const row = rows[0];
      if (!row) return null;
      return {
        sessionId: Number(row.id),
        tenantId: Number(row.tenant_id),
        tenantName: row.tenant_name ?? null,
        organizationId: row.org_id != null ? Number(row.org_id) : null,
        expiresAt: new Date(row.expires_at as string).toISOString(),
      };
    } catch {
      // Table missing (pre-migration) or transient error: never block auth.
      return null;
    }
  }

  // --------------------------------------------------------------------------
  // Cross-subdomain sign-in handoff (Phase C)
  // --------------------------------------------------------------------------

  /**
   * Issues a short-lived, single-use handoff ticket for the authenticated user
   * and the destination workspace they should land on (their tenant subdomain,
   * or the admin host for a platform admin). The ticket is exchanged on the
   * destination host for that host's own session — no broad cross-domain cookie.
   */
  public async issueHandoff(
    user: AuthUser,
    target?: HandoffTarget,
  ): Promise<{ ticket: string; destination: HandoffDestination }> {
    // No target → the caller's default destination (unchanged login behavior).
    // With a target → authorize it server-side before minting the ticket.
    const destination = target
      ? await this.authorizeHandoffTarget(user, target)
      : this.resolveDestination(user);
    // The ticket remembers the workspace it was authorized for; the session
    // minted from it is bound to that workspace (see exchangeHandoff).
    const ticket = await this.tokens.issue(
      user.id,
      'AUTH_HANDOFF',
      encodeHandoffContext(
        workspaceContextOf(destination),
        user.sessionMfa === true,
        user.sessionFamilyId ?? null,
      ),
    );
    return { ticket, destination };
  }

  private resolveDestination(user: AuthUser): HandoffDestination {
    if (user.scope === 'PLATFORM') return { kind: 'admin', subdomain: null };
    if (user.tenantSubdomain) return { kind: 'tenant', subdomain: user.tenantSubdomain };
    return { kind: 'legacy', subdomain: null };
  }

  /**
   * Authorizes a requested workspace-switch target. The frontend-supplied target
   * is a context request, NOT proof of access: a tenant user may only reach their
   * own workspace; only a platform admin may reach the admin host or another
   * tenant (audited). The destination host's WorkspaceContextGuard re-validates
   * independently, so this is the first of two enforcement layers.
   */
  private async authorizeHandoffTarget(
    user: AuthUser,
    target: HandoffTarget,
  ): Promise<HandoffDestination> {
    // Switching workspaces is a super-admin-only power, gated by the
    // `workspaces.switch` permission. (The default login handoff carries no
    // target and never reaches here, so ordinary sign-in is unaffected.)
    if (!user.permissions?.includes('workspaces.switch')) {
      this.auditWorkspaceDenied(user, target.kind === 'admin' ? 'admin' : (target.subdomain ?? ''));
      throw new ForbiddenException('You do not have permission to switch workspaces.');
    }
    if (target.kind === 'admin') {
      if (user.scope !== 'PLATFORM') {
        this.auditWorkspaceDenied(user, 'admin');
        throw new ForbiddenException(
          'Only a platform administrator can open the administration workspace.',
        );
      }
      return { kind: 'admin', subdomain: null };
    }

    const sub = (target.subdomain || '').trim().toLowerCase();
    if (!sub) throw new BadRequestException('A target workspace is required.');
    const rows = (await this.db.query('SELECT id, name FROM tenants WHERE subdomain = ? LIMIT 1', [
      sub,
    ])) as Array<{ id: number; name: string }>;
    const tenant = rows[0];

    if (user.scope === 'PLATFORM') {
      if (!tenant) throw new NotFoundException('Workspace not found.');
      // Privileged cross-tenant access — audited at the point of switching.
      this.audit.record({
        tenantId: Number(tenant.id),
        actorType: 'USER',
        actorId: String(user.id),
        actorName: user.fullName,
        actorRole: user.roles[0] ?? null,
        action: 'WORKSPACE_SWITCH',
        module: 'Platform',
        description: `Opened tenant workspace "${tenant.name}" (${sub}).`,
        resourceType: 'workspace',
        resourceId: sub,
        status: 'SUCCESS',
      });
      return { kind: 'tenant', subdomain: sub };
    }

    // TENANT user: only their own workspace; never reveal another tenant exists.
    if (!tenant || sub !== (user.tenantSubdomain || '').toLowerCase()) {
      this.auditWorkspaceDenied(user, sub);
      throw new NotFoundException('Workspace not found.');
    }
    return { kind: 'tenant', subdomain: sub };
  }

  private auditWorkspaceDenied(user: AuthUser, target: string): void {
    this.audit.record({
      tenantId: user.tenantId ?? null,
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      actorRole: user.roles[0] ?? null,
      action: 'WORKSPACE_SWITCH',
      module: 'Platform',
      description: `Denied workspace switch to "${target}".`,
      resourceType: 'workspace',
      resourceId: target,
      status: 'FAILED',
    });
  }

  /**
   * Consumes a handoff ticket (single-use, short TTL) and mints a fresh JWT for
   * the destination host. Fails closed if the ticket is unknown/used/expired.
   */
  public async exchangeHandoff(
    ticket: string,
  ): Promise<{ token: string; expiresIn: number; user: AuthUser }> {
    const consumed = await this.tokens.consumeWithContext('AUTH_HANDOFF', (ticket || '').trim());
    const userId = consumed?.userId;
    if (!userId) {
      throw new UnauthorizedException('This sign-in link has expired. Please sign in again.');
    }
    const authUser = await this.loadAuthUser(userId);
    if (!authUser) throw new UnauthorizedException('Account could not be loaded.');
    // The new session keeps the workspace the ticket was authorized for and
    // whether the issuing session had passed two-step verification.
    const { ws, mfa, familyId: fromSignIn } = decodeHandoffContext(consumed.context ?? null);
    authUser.sessionWorkspace = ws;
    authUser.sessionMfa = mfa;
    // The workspace session joins the sign-in that issued the ticket, so signing
    // out on either host ends both. Refused when that sign-in has already ended.
    const { token, sessionId, familyId, expiresIn } = await this.openSession(authUser, {
      ws,
      mfa,
      familyId: fromSignIn,
    });
    authUser.sessionId = sessionId;
    authUser.sessionFamilyId = familyId;
    this.audit.record({
      actorType: 'USER',
      actorId: String(userId),
      actorName: authUser.fullName,
      actorRole: authUser.roles[0] ?? null,
      action: 'AUTH_HANDOFF',
      module: 'Authentication',
      description: `Cross-workspace sign-in completed for "${authUser.email}".`,
      resourceType: 'auth',
      status: 'SUCCESS',
    });
    return { token, expiresIn, user: authUser };
  }

  public async changePassword(
    userId: number,
    currentPassword: string,
    newPassword: string,
    ctx: AuthContext = {},
    /** The sign-in making the change stays signed in; every other one ends. */
    keepFamilyId: number | null = null,
  ): Promise<void> {
    const user = await this.users.findById(userId);
    if (!user) throw new UnauthorizedException('Account not found.');
    const ok = await verifyPassword(currentPassword, user.password_hash);
    if (!ok) {
      this.audit.record({
        actorType: 'USER',
        actorId: String(userId),
        actorName: user.full_name,
        action: 'CHANGE_PASSWORD',
        module: 'Authentication',
        description: 'Password change failed — current password incorrect.',
        resourceType: 'user',
        resourceId: String(userId),
        status: 'FAILED',
        ipAddress: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        correlationId: ctx.correlationId ?? null,
      });
      throw new BadRequestException('Current password is incorrect.');
    }
    if (!newPassword || newPassword.length < 8) {
      throw new BadRequestException('New password must be at least 8 characters.');
    }
    const passwordHash = await hashPassword(newPassword);
    await this.users.update(userId, { passwordHash, mustChangePassword: false });
    await this.sessions.revokeAllForUser(userId, 'PASSWORD_CHANGED', keepFamilyId);
    await recordSecurityNotice(this.db, {
      userId,
      kind: 'PASSWORD_CHANGED',
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      actorFamilyId: keepFamilyId,
    });
    this.audit.record({
      actorType: 'USER',
      actorId: String(userId),
      actorName: user.full_name,
      action: 'CHANGE_PASSWORD',
      module: 'Authentication',
      description: 'User changed their password.',
      resourceType: 'user',
      resourceId: String(userId),
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
  }
}

/** The workspace binding stored on a handoff ticket and carried in the JWT `ws` claim. */
export function workspaceContextOf(destination: HandoffDestination): string | null {
  if (destination.kind === 'admin') return 'admin';
  if (destination.kind === 'tenant' && destination.subdomain) {
    return `tenant:${destination.subdomain.toLowerCase()}`;
  }
  return null;
}

/**
 * Ticket context = workspace binding, plus `|mfa` when the issuing session
 * passed two-step, plus `|f<id>` naming the sign-in (session family) it came
 * from. Fits user_tokens.context (100): 'tenant:' + 63-char subdomain + flags.
 */
export function encodeHandoffContext(
  ws: string | null,
  mfa: boolean,
  familyId: number | null = null,
): string | null {
  const flags = [mfa ? 'mfa' : '', familyId ? `f${familyId}` : ''].filter(Boolean);
  if (!flags.length) return ws;
  return [ws ?? '', ...flags].join('|');
}

export function decodeHandoffContext(context: string | null): {
  ws: string | null;
  mfa: boolean;
  familyId: number | null;
} {
  if (!context) return { ws: null, mfa: false, familyId: null };
  const [ws, ...flags] = context.split('|');
  const fam = flags.find((f) => /^f\d+$/.test(f));
  return {
    ws: ws ? ws : null,
    mfa: flags.includes('mfa'),
    familyId: fam ? Number(fam.slice(1)) : null,
  };
}

/** Wrong codes allowed per sign-in challenge before it is invalidated. */
export const MFA_MAX_ATTEMPTS = 5;

export interface LoginSession {
  token: string;
  expiresIn: number;
  user: AuthUser;
  /**
   * Set when this sign-in remembered the browser: the secret for the
   * HttpOnly `device_trust` cookie. The dashboard proxy moves it into the
   * cookie and removes it from the body the browser sees.
   */
  deviceTrust?: { token: string; expiresAt: string };
}
export interface MfaChallengeResult {
  mfaRequired: 'enroll' | 'verify';
  challenge: string;
  expiresIn: number;
}
export type LoginResult = LoginSession | MfaChallengeResult;
