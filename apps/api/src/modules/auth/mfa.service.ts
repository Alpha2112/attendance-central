import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DatabaseClient, verifyPassword, type UserEntity } from '@attendance/database';
import type { AppConfig } from '@attendance/config';
import { CONFIG_TOKEN } from '../config/config.module.js';
import { AuditService } from '../audit/audit.service.js';
import { MailerService } from '../mailer/mailer.service.js';
import { recordSecurityNotice, type SecurityNoticeKind } from './security-notices.js';
import { decryptSecret, encryptSecret, isEncryptedSecret } from '../devices/device-credentials.js';
import { activeTenantScope, ownsTenantRow } from './tenant-scope.js';
import { PLATFORM_ROLE, type AuthUser } from './auth.types.js';
import {
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  normalizeRecoveryCode,
  otpauthUri,
  verifyTotp,
} from './totp.js';
import { revokeUserSessions } from './sessions.service.js';

/** Who in a workspace must use two-step sign-in. */
export type MfaPolicy = 'OFF' | 'ADMINS' | 'ALL';
export const MFA_POLICIES: readonly MfaPolicy[] = ['OFF', 'ADMINS', 'ALL'];

/** Why an account must use two-step sign-in (null = optional for it). */
export type MfaRequirement = 'platform' | 'workspace' | null;

/**
 * "Administrators" for the ADMINS workspace policy: anyone who can change who
 * has access or what the workspace pays for.
 */
export const MFA_ADMIN_PERMISSIONS = [
  'users.create',
  'users.edit',
  'users.delete',
  'users.assign_roles',
  'users.reset_password',
  'roles.create',
  'roles.edit',
  'roles.assign_permissions',
  'security.edit_policy',
  'security.reset_mfa',
  'billing.manage',
] as const;

/** Consecutive wrong codes (across sign-ins) before two-step checks lock. */
export const MFA_LOCK_THRESHOLD = 10;
export const MFA_LOCK_MINUTES = 15;
/** Shown in the authenticator app next to the account. */
export const MFA_ISSUER = 'Techive Attendance';
/** Recovery codes left at which the user is warned to generate new ones. */
export const MFA_LOW_RECOVERY_CODES = 3;

const PLATFORM_SETTING = 'mfa_platform_admins_required';

export interface MfaAccountFacts {
  isPlatform: boolean;
  tenantPolicy: MfaPolicy;
  isWorkspaceAdmin: boolean;
  /**
   * A platform administrator who turned off their own two-step sign-in: exempt
   * from the platform requirement (migration 048). Never affects a workspace policy.
   */
  optedOut?: boolean;
}

export interface AuditCtx {
  ip?: string | null;
  userAgent?: string | null;
  correlationId?: string | null;
}

type UserRow = UserEntity & { tenant_id?: number | null };

function affected(res: unknown): number | null {
  const r = res as { affectedRows?: number } | null;
  return r && typeof r.affectedRows === 'number' ? r.affectedRows : null;
}

export function parseRecoveryHashes(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function normalizePolicy(v: unknown): MfaPolicy {
  const s = String(v ?? '').toUpperCase();
  return (MFA_POLICIES as readonly string[]).includes(s) ? (s as MfaPolicy) : 'OFF';
}

/**
 * Two-step sign-in (TOTP) policy, protection and account management, shared by
 * the sign-in flow (AuthService) and the dashboard endpoints (SecurityController).
 *
 * Production rules it implements (OWASP MFA cheat sheet / NIST SP 800-63B):
 *   - secrets encrypted at rest; recovery codes stored only as hashes, shown once;
 *   - each code accepted once (replay-proof); per-account lockout after
 *     consecutive wrong codes, on top of per-IP rate limits;
 *   - sensitive changes (turn off, new recovery codes, replace authenticator)
 *     need a current code; admin resets need the admin's own two-step session;
 *   - turning it off / a reset signs the account out everywhere;
 *   - every change is audited and the account owner is emailed.
 */
@Injectable()
export class MfaService {
  private platformCache: { value: boolean; at: number } | null = null;

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    @Inject(AuditService) private readonly audit: AuditService,
    @Optional() @Inject(MailerService) private readonly mailer?: MailerService,
  ) {}

  // --------------------------------------------------------------------------
  // Secrets
  // --------------------------------------------------------------------------

  private key(): Buffer {
    return createHash('sha256').update(this.config.MFA_ENCRYPTION_KEY, 'utf8').digest();
  }

  public encrypt(secret: string): string {
    return encryptSecret(secret, this.key());
  }

  public decrypt(stored: string | null | undefined): string | undefined {
    return isEncryptedSecret(stored) ? decryptSecret(stored, this.key()) : undefined;
  }

  public newSetup(email: string): { secret: string; otpauthUri: string; enc: string } {
    const secret = generateTotpSecret();
    return { secret, otpauthUri: otpauthUri(secret, email, MFA_ISSUER), enc: this.encrypt(secret) };
  }

  // --------------------------------------------------------------------------
  // Policy
  // --------------------------------------------------------------------------

  /** Is the platform-admin requirement fixed on by the server (PLATFORM_MFA_REQUIRED=true)? */
  public platformLockedByServer(): boolean {
    return this.config.PLATFORM_MFA_REQUIRED === true;
  }

  /** Effective platform-admin requirement (server floor, else the platform setting). */
  public async platformRequired(): Promise<boolean> {
    if (this.platformLockedByServer()) return true;
    const now = Date.now();
    if (this.platformCache && now - this.platformCache.at < 15_000) return this.platformCache.value;
    // Off by default (migration 049): a missing setting = not required. An
    // unreadable setting still fails closed (required).
    let value = false;
    try {
      const rows = (await this.db.query(
        'SELECT value FROM platform_settings WHERE setting_key = ? LIMIT 1',
        [PLATFORM_SETTING],
      )) as Array<{ value: unknown }>;
      if (rows[0]) {
        const v = typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value;
        value = v !== false;
      }
    } catch {
      value = true;
    }
    this.platformCache = { value, at: now };
    return value;
  }

  public async requirementFor(f: MfaAccountFacts): Promise<MfaRequirement> {
    if (f.isPlatform) {
      return !f.optedOut && (await this.platformRequired()) ? 'platform' : null;
    }
    if (f.tenantPolicy === 'ALL') return 'workspace';
    if (f.tenantPolicy === 'ADMINS' && f.isWorkspaceAdmin) return 'workspace';
    return null;
  }

  public static isWorkspaceAdmin(permissions: readonly string[]): boolean {
    return MFA_ADMIN_PERMISSIONS.some((p) => permissions.includes(p));
  }

  /** Facts for a user row (roles, permissions, the home tenant's policy). */
  public async factsFor(userId: number, organizationId: number | null | undefined) {
    const [roles, perms, rows] = await Promise.all([
      this.db.query(
        `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
        [userId],
      ) as Promise<Array<{ code: string }>>,
      this.db.query(
        `SELECT DISTINCT p.code FROM user_roles ur
           JOIN role_permissions rp ON rp.role_id = ur.role_id
           JOIN permissions p ON p.id = rp.permission_id
          WHERE ur.user_id = ?`,
        [userId],
      ) as Promise<Array<{ code: string }>>,
      this.db.query(
        `SELECT t.id, t.subdomain, t.mfa_policy FROM organizations o
           JOIN tenants t ON t.id = o.tenant_id WHERE o.id = ? LIMIT 1`,
        [Number(organizationId) || 1],
      ) as Promise<Array<{ id: number; subdomain: string | null; mfa_policy: string | null }>>,
    ]);
    const permissions = perms.map((p) => p.code);
    return {
      isPlatform: roles.some((r) => r.code === PLATFORM_ROLE),
      tenantId: rows[0]?.id != null ? Number(rows[0].id) : null,
      tenantSubdomain: rows[0]?.subdomain ?? null,
      tenantPolicy: normalizePolicy(rows[0]?.mfa_policy),
      isWorkspaceAdmin: MfaService.isWorkspaceAdmin(permissions),
    };
  }

  // --------------------------------------------------------------------------
  // Lockout (per account, across sign-ins) + code checking
  // --------------------------------------------------------------------------

  public assertNotLocked(user: Pick<UserEntity, 'mfa_locked_until'>): void {
    const until = user.mfa_locked_until ? new Date(user.mfa_locked_until).getTime() : 0;
    if (until > Date.now()) {
      const minutes = Math.max(1, Math.ceil((until - Date.now()) / 60_000));
      throw new HttpException(
        {
          message: `Too many wrong codes. Two-step sign-in is locked for ${minutes} more minute${
            minutes === 1 ? '' : 's'
          }.`,
          error: 'MFA_LOCKED',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Counts a wrong code; locks the account's two-step checks at the threshold. */
  public async recordFailure(user: UserRow, ctx: AuditCtx, where: string): Promise<boolean> {
    await this.db.query(
      'UPDATE users SET mfa_failed_attempts = mfa_failed_attempts + 1 WHERE id = ?',
      [user.id],
    );
    const rows = (await this.db.query('SELECT mfa_failed_attempts FROM users WHERE id = ?', [
      user.id,
    ])) as Array<{ mfa_failed_attempts: number }>;
    const n = Number(rows[0]?.mfa_failed_attempts ?? 0);
    this.record(
      user,
      ctx,
      'MFA_CODE_REJECTED',
      `Wrong two-step code (${where}) — ${n} in a row.`,
      'FAILED',
    );
    if (n >= MFA_LOCK_THRESHOLD) {
      const until = new Date(Date.now() + MFA_LOCK_MINUTES * 60_000);
      await this.db.query(
        'UPDATE users SET mfa_locked_until = ?, mfa_failed_attempts = 0 WHERE id = ?',
        [until, user.id],
      );
      this.record(
        user,
        ctx,
        'MFA_LOCKED',
        `Two-step sign-in locked for ${MFA_LOCK_MINUTES} minutes after ${n} wrong codes.`,
        'FAILED',
      );
      await this.event(user, 'MFA_LOCKED', ctx, {
        detail: `Locked for ${MFA_LOCK_MINUTES} minutes after ${n} wrong codes.`,
      });
      this.notify(
        user,
        'Two-step sign-in temporarily locked',
        `We locked two-step sign-in on your account for ${MFA_LOCK_MINUTES} minutes after ${n} wrong codes in a row. If this was not you, someone may know your password — change it now.`,
      );
      return true;
    }
    return false;
  }

  public async recordSuccess(userId: number): Promise<void> {
    await this.db.query(
      'UPDATE users SET mfa_failed_attempts = 0, mfa_locked_until = NULL WHERE id = ? AND (mfa_failed_attempts <> 0 OR mfa_locked_until IS NOT NULL)',
      [userId],
    );
  }

  /**
   * Checks a TOTP code (replay-proof) or, when allowed, a one-time recovery code
   * against the ACTIVE authenticator. Returns how it matched, or null. Does not
   * count failures — callers decide (see checkOrFail).
   */
  public async checkCode(
    user: UserRow,
    code: string,
    ctx: AuditCtx,
    allowRecovery: boolean,
  ): Promise<{ method: 'totp' | 'recovery'; recoveryLeft?: number } | null> {
    const secret = this.decrypt(user.mfa_secret_enc);
    const step = secret ? verifyTotp(secret, code, user.mfa_last_step ?? null) : null;
    if (step != null) {
      const res = await this.db.query(
        `UPDATE users SET mfa_last_step = ?
          WHERE id = ? AND (mfa_last_step IS NULL OR mfa_last_step < ?)`,
        [step, user.id, step],
      );
      if (affected(res) === 0) return null; // the same code was just used (race)
      user.mfa_last_step = step;
      return { method: 'totp' };
    }
    if (!allowRecovery) return null;
    const hashes = parseRecoveryHashes(user.mfa_recovery_hashes);
    const h = hashRecoveryCode(code);
    if (!normalizeRecoveryCode(code) || !hashes.includes(h)) return null;
    const left = hashes.filter((x) => x !== h);
    const next = JSON.stringify(left);
    // Compare-and-set: one recovery code can never be spent twice.
    const res = await this.db.query(
      'UPDATE users SET mfa_recovery_hashes = ? WHERE id = ? AND mfa_recovery_hashes = ?',
      [next, user.id, user.mfa_recovery_hashes],
    );
    if (affected(res) === 0) return null;
    user.mfa_recovery_hashes = next;
    this.record(
      user,
      ctx,
      'MFA_RECOVERY_CODE_USED',
      `Recovery code used — ${left.length} left.`,
      'SUCCESS',
    );
    await this.event(user, 'MFA_RECOVERY_CODE_USED', ctx, {
      detail: `${left.length} recovery code${left.length === 1 ? '' : 's'} left.`,
    });
    this.notify(
      user,
      'A recovery code was used',
      `A one-time recovery code was just used on your account. ${left.length} recovery code${
        left.length === 1 ? '' : 's'
      } left. If this was not you, change your password and contact your administrator.`,
    );
    return { method: 'recovery', recoveryLeft: left.length };
  }

  /** checkCode + lockout: throws on a wrong code (or a locked account). */
  public async checkOrFail(
    user: UserRow,
    code: string,
    ctx: AuditCtx,
    where: string,
    allowRecovery = true,
  ): Promise<{ method: 'totp' | 'recovery'; recoveryLeft?: number }> {
    this.assertNotLocked(user);
    const ok = await this.checkCode(user, code, ctx, allowRecovery);
    if (!ok) {
      const locked = await this.recordFailure(user, ctx, where);
      if (locked) this.assertNotLocked({ mfa_locked_until: new Date(Date.now() + 60_000) });
      throw new BadRequestException(
        allowRecovery
          ? 'That code is not valid. Use the current code from your authenticator app or a recovery code.'
          : 'That code is not valid. Use the current code from your authenticator app.',
      );
    }
    await this.recordSuccess(user.id);
    return ok;
  }

  // --------------------------------------------------------------------------
  // Sessions
  // --------------------------------------------------------------------------

  /** Signs the account out everywhere: sessions issued before now are refused. */
  public async revokeSessions(userId: number): Promise<void> {
    await this.db.query('UPDATE users SET sessions_valid_after = ? WHERE id = ?', [
      new Date(),
      userId,
    ]);
    // Mark the session records too (the cutoff above is what refuses them).
    await revokeUserSessions(this.db, userId, 'MFA_CHANGED');
    await this.db.query(
      `UPDATE user_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL
          AND type IN ('MFA_CHALLENGE', 'AUTH_HANDOFF')`,
      [new Date(), userId],
    );
  }

  // --------------------------------------------------------------------------
  // The signed-in user's own two-step sign-in
  // --------------------------------------------------------------------------

  private async row(userId: number): Promise<UserRow> {
    const rows = (await this.db.query(
      `SELECT u.*, o.tenant_id FROM users u
         LEFT JOIN organizations o ON o.id = u.organization_id
        WHERE u.id = ? LIMIT 1`,
      [userId],
    )) as UserRow[];
    if (!rows[0]) throw new NotFoundException('Account not found.');
    return rows[0];
  }

  public async status(me: AuthUser) {
    const u = await this.row(me.id);
    const facts = await this.factsFor(u.id, u.organization_id);
    const requiredBy = await this.requirementFor({ ...facts, optedOut: !!u.mfa_opted_out_at });
    const enabled = !!u.mfa_enabled_at;
    const left = parseRecoveryHashes(u.mfa_recovery_hashes).length;
    const lockedUntil =
      u.mfa_locked_until && new Date(u.mfa_locked_until).getTime() > Date.now()
        ? new Date(u.mfa_locked_until).toISOString()
        : null;
    return {
      enabled,
      enabledAt: u.mfa_enabled_at ? new Date(u.mfa_enabled_at).toISOString() : null,
      requiredBy,
      // A platform administrator may always turn off their own (opting out of
      // the platform requirement); a workspace policy still can't be overridden.
      canDisable: enabled && requiredBy !== 'workspace',
      isPlatform: facts.isPlatform,
      optedOut: !!u.mfa_opted_out_at,
      recoveryCodesLeft: enabled ? left : 0,
      recoveryCodesLow: enabled && left <= MFA_LOW_RECOVERY_CODES,
      lockedUntil,
      sessionVerified: me.sessionMfa === true,
    };
  }

  /**
   * Step 1 of turning it on (or replacing the authenticator): a new secret, kept
   * as PENDING — an active authenticator keeps working until step 2. Replacing
   * needs a current code (or recovery code).
   */
  public async startAuthenticator(me: AuthUser, currentCode: string | undefined, ctx: AuditCtx) {
    const u = await this.row(me.id);
    if (u.mfa_enabled_at) {
      if (!currentCode) {
        throw new BadRequestException('Enter a current code to replace your authenticator.');
      }
      await this.checkOrFail(u, currentCode, ctx, 'replace authenticator');
    }
    const setup = this.newSetup(u.email);
    await this.db.query('UPDATE users SET mfa_pending_secret_enc = ? WHERE id = ?', [
      setup.enc,
      u.id,
    ]);
    return { secret: setup.secret, otpauthUri: setup.otpauthUri };
  }

  /**
   * Step 2: a valid code from the new authenticator activates it. First time:
   * returns recovery codes. The account is signed out everywhere else; the
   * caller issues a fresh (two-step verified) session for this browser.
   */
  public async confirmAuthenticator(me: AuthUser, code: string, ctx: AuditCtx) {
    const u = await this.row(me.id);
    this.assertNotLocked(u);
    const secret = this.decrypt(u.mfa_pending_secret_enc);
    if (!secret) throw new BadRequestException('Start the authenticator setup first.');
    const step = verifyTotp(secret, code, null);
    if (step == null) {
      await this.recordFailure(u, ctx, 'authenticator setup');
      throw new BadRequestException(
        'That code is not valid. Check that the time on your phone is correct and try again.',
      );
    }
    const firstTime = !u.mfa_enabled_at;
    const recoveryCodes = firstTime ? generateRecoveryCodes() : null;
    await this.db.query(
      `UPDATE users SET mfa_secret_enc = mfa_pending_secret_enc, mfa_pending_secret_enc = NULL,
              mfa_enabled_at = COALESCE(mfa_enabled_at, ?), mfa_last_step = ?,
              mfa_recovery_hashes = COALESCE(?, mfa_recovery_hashes),
              mfa_failed_attempts = 0, mfa_locked_until = NULL, mfa_opted_out_at = NULL
        WHERE id = ? AND mfa_pending_secret_enc = ?`,
      [
        new Date(),
        step,
        recoveryCodes ? JSON.stringify(recoveryCodes.map(hashRecoveryCode)) : null,
        u.id,
        u.mfa_pending_secret_enc,
      ],
    );
    await this.revokeSessions(u.id);
    this.record(
      u,
      ctx,
      firstTime ? 'MFA_ENABLED' : 'MFA_AUTHENTICATOR_REPLACED',
      firstTime ? 'Two-step sign-in turned on.' : 'Authenticator app replaced.',
      'SUCCESS',
    );
    await this.event(u, firstTime ? 'MFA_ENABLED' : 'MFA_AUTHENTICATOR_REPLACED', ctx, {
      actorFamilyId: me.sessionFamilyId,
    });
    this.notify(
      u,
      firstTime ? 'Two-step sign-in is on' : 'Your authenticator app was replaced',
      firstTime
        ? 'Two-step sign-in was turned on for your account. You will need a code from your authenticator app each time you sign in.'
        : 'The authenticator app for your account was replaced. Codes from the old app no longer work.',
    );
    return { firstTime, recoveryCodes };
  }

  /** New recovery codes (the old ones stop working). Needs a current code. */
  public async regenerateRecoveryCodes(me: AuthUser, code: string, ctx: AuditCtx) {
    const u = await this.row(me.id);
    if (!u.mfa_enabled_at) throw new BadRequestException('Two-step sign-in is not on.');
    await this.checkOrFail(u, code, ctx, 'new recovery codes', false);
    const codes = generateRecoveryCodes();
    await this.db.query('UPDATE users SET mfa_recovery_hashes = ? WHERE id = ?', [
      JSON.stringify(codes.map(hashRecoveryCode)),
      u.id,
    ]);
    this.record(
      u,
      ctx,
      'MFA_RECOVERY_CODES_REGENERATED',
      'New recovery codes generated.',
      'SUCCESS',
    );
    await this.event(u, 'MFA_RECOVERY_CODES_REGENERATED', ctx, {
      actorFamilyId: me.sessionFamilyId,
    });
    this.notify(
      u,
      'New recovery codes were generated',
      'New two-step recovery codes were generated for your account. The previous codes no longer work.',
    );
    return { recoveryCodes: codes };
  }

  /** Turn it off — only when no policy requires it; needs the password + a code. */
  public async disable(me: AuthUser, password: string, code: string, ctx: AuditCtx) {
    const u = await this.row(me.id);
    if (!u.mfa_enabled_at) throw new BadRequestException('Two-step sign-in is not on.');
    const facts = await this.factsFor(u.id, u.organization_id);
    const requiredBy = await this.requirementFor(facts);
    if (requiredBy === 'workspace') {
      throw new ForbiddenException(
        'Your workspace requires two-step sign-in, so it cannot be turned off.',
      );
    }
    // A platform administrator turning it off opts their own account out of the
    // platform requirement (other administrators are unaffected).
    const optOut = facts.isPlatform && requiredBy === 'platform';
    if (!(await verifyPassword(password || '', u.password_hash))) {
      await this.recordFailure(u, ctx, 'turn off (wrong password)');
      throw new BadRequestException('Your password is not correct.');
    }
    await this.checkOrFail(u, code, ctx, 'turn off');
    await this.clear(u.id);
    if (optOut) {
      await this.db.query('UPDATE users SET mfa_opted_out_at = NOW(6) WHERE id = ?', [u.id]);
    }
    await this.revokeSessions(u.id);
    this.record(
      u,
      ctx,
      'MFA_DISABLED',
      optOut
        ? 'Two-step sign-in turned off — platform administrator opted out of the platform requirement.'
        : 'Two-step sign-in turned off.',
      'SUCCESS',
    );
    await this.event(u, 'MFA_DISABLED', ctx, { actorFamilyId: me.sessionFamilyId });
    this.notify(
      u,
      'Two-step sign-in was turned off',
      'Two-step sign-in was turned off for your account. If this was not you, change your password and contact your administrator immediately.',
    );
  }

  private async clear(userId: number): Promise<void> {
    await this.db.query(
      `UPDATE users SET mfa_secret_enc = NULL, mfa_pending_secret_enc = NULL, mfa_enabled_at = NULL,
              mfa_last_step = NULL, mfa_recovery_hashes = NULL, mfa_failed_attempts = 0,
              mfa_locked_until = NULL, mfa_opted_out_at = NULL
        WHERE id = ?`,
      [userId],
    );
  }

  // --------------------------------------------------------------------------
  // Administration
  // --------------------------------------------------------------------------

  /** An admin action on two-step sign-in needs the admin's own verified session. */
  public assertStepUp(actor: AuthUser): void {
    if (actor.sessionMfa !== true) {
      throw new ForbiddenException({
        message:
          'Turn on two-step sign-in for your own account and sign in with it before changing two-step settings.',
        error: 'MFA_STEP_UP_REQUIRED',
      });
    }
  }

  /** Resets a member's two-step sign-in (lost phone + no recovery codes). */
  public async resetForUser(actor: AuthUser, targetId: number, reason: string, ctx: AuditCtx) {
    this.assertStepUp(actor);
    const why = (reason || '').trim();
    if (why.length < 5) throw new BadRequestException('Give a reason for the reset.');
    if (targetId === actor.id) {
      throw new BadRequestException('Manage your own two-step sign-in from My account → Security.');
    }
    const u = await this.row(targetId).catch(() => null);
    const tenantCtx = {
      userId: actor.id,
      organizationId: actor.organizationId,
      tenantId: actor.tenantId,
      scope: actor.scope,
      workspaceTenantId: actor.workspaceTenantId ?? null,
    };
    if (!u || !ownsTenantRow(tenantCtx, u.tenant_id ?? null)) {
      throw new NotFoundException('User not found.');
    }
    const facts = await this.factsFor(u.id, u.organization_id);
    if (facts.isPlatform && actor.scope !== 'PLATFORM') {
      throw new NotFoundException('User not found.');
    }
    await this.clear(u.id);
    await this.revokeSessions(u.id);
    this.audit.record({
      tenantId: u.tenant_id ?? null,
      actorType: 'USER',
      actorId: String(actor.id),
      actorName: actor.fullName,
      actorRole: actor.roles[0] ?? null,
      action: 'MFA_RESET',
      module: 'Security',
      description: `Reset two-step sign-in for "${u.email}" — reason: ${why.slice(0, 300)}`,
      resourceType: 'user',
      resourceId: String(u.id),
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
    await this.event(u, 'MFA_RESET', ctx, { byAdmin: true });
    this.notify(
      u,
      'Your two-step sign-in was reset',
      `An administrator reset two-step sign-in on your account and signed it out everywhere. ${
        facts.isPlatform || facts.tenantPolicy !== 'OFF'
          ? 'You will set up an authenticator app again at your next sign-in.'
          : 'You can turn it on again from My account → Security.'
      } If you did not ask for this, contact your administrator.`,
    );
    return { reset: true };
  }

  /** The workspace the actor administers (its active tenant), or 400. */
  private workspaceTenantOf(actor: AuthUser): number {
    const active = activeTenantScope({
      userId: actor.id,
      organizationId: actor.organizationId,
      tenantId: actor.tenantId,
      scope: actor.scope,
      workspaceTenantId: actor.workspaceTenantId ?? null,
    });
    if (active.tenantId == null) {
      throw new BadRequestException('Open a tenant workspace to manage its security settings.');
    }
    return active.tenantId;
  }

  /** Workspace policy + who has two-step sign-in, for the Security page. */
  public async getWorkspaceSecurity(actor: AuthUser) {
    const tenantId = this.workspaceTenantOf(actor);
    const t = (await this.db.query(
      'SELECT id, name, mfa_policy FROM tenants WHERE id = ? LIMIT 1',
      [tenantId],
    )) as Array<{ id: number; name: string; mfa_policy: string | null }>;
    if (!t[0]) throw new NotFoundException('Workspace not found.');
    const users = (await this.db.query(
      `SELECT u.id, u.email, u.full_name, u.status, u.mfa_enabled_at,
              EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                       WHERE ur.user_id = u.id AND r.code = ?) AS is_platform,
              EXISTS (SELECT 1 FROM user_roles ur
                        JOIN role_permissions rp ON rp.role_id = ur.role_id
                        JOIN permissions p ON p.id = rp.permission_id
                       WHERE ur.user_id = u.id AND p.code IN (${MFA_ADMIN_PERMISSIONS.map(() => '?').join(',')})) AS is_admin
         FROM users u JOIN organizations o ON o.id = u.organization_id
        WHERE o.tenant_id = ?
        ORDER BY u.full_name ASC`,
      [PLATFORM_ROLE, ...MFA_ADMIN_PERMISSIONS, tenantId],
    )) as Array<{
      id: number;
      email: string;
      full_name: string;
      status: string;
      mfa_enabled_at: Date | null;
      is_platform: number;
      is_admin: number;
    }>;
    const policy = normalizePolicy(t[0].mfa_policy);
    const members = users
      .filter((u) => !Number(u.is_platform))
      .map((u) => {
        const isAdmin = !!Number(u.is_admin);
        return {
          id: Number(u.id),
          email: u.email,
          fullName: u.full_name,
          status: u.status,
          isAdmin,
          mfaEnabled: !!u.mfa_enabled_at,
          required: policy === 'ALL' || (policy === 'ADMINS' && isAdmin),
        };
      });
    return {
      tenantId,
      tenantName: t[0].name,
      policy,
      actorVerified: actor.sessionMfa === true,
      stats: {
        members: members.length,
        enabled: members.filter((m) => m.mfaEnabled).length,
        requiredNotSetUp: members.filter((m) => m.required && !m.mfaEnabled).length,
      },
      members,
    };
  }

  public async setWorkspacePolicy(actor: AuthUser, policy: MfaPolicy, ctx: AuditCtx) {
    this.assertStepUp(actor);
    const tenantId = this.workspaceTenantOf(actor);
    const before = (await this.db.query('SELECT mfa_policy FROM tenants WHERE id = ? LIMIT 1', [
      tenantId,
    ])) as Array<{ mfa_policy: string | null }>;
    if (!before[0]) throw new NotFoundException('Workspace not found.');
    const from = normalizePolicy(before[0].mfa_policy);
    await this.db.query('UPDATE tenants SET mfa_policy = ? WHERE id = ?', [policy, tenantId]);
    this.audit.record({
      tenantId,
      actorType: 'USER',
      actorId: String(actor.id),
      actorName: actor.fullName,
      actorRole: actor.roles[0] ?? null,
      action: 'MFA_POLICY_CHANGED',
      module: 'Security',
      description: `Two-step sign-in policy changed from ${from} to ${policy}.`,
      resourceType: 'tenant',
      resourceId: String(tenantId),
      beforeState: { mfaPolicy: from },
      afterState: { mfaPolicy: policy },
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
    return this.getWorkspaceSecurity(actor);
  }

  /** Platform-admin requirement + enrollment, for Platform Settings. */
  public async getPlatformSecurity(actor: AuthUser) {
    if (actor.scope !== 'PLATFORM') throw new ForbiddenException('Platform administrators only.');
    const admins = (await this.db.query(
      `SELECT u.id, u.email, u.full_name, u.mfa_enabled_at, u.mfa_opted_out_at FROM users u
        WHERE EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                       WHERE ur.user_id = u.id AND r.code = ?)
        ORDER BY u.full_name ASC`,
      [PLATFORM_ROLE],
    )) as Array<{
      id: number;
      email: string;
      full_name: string;
      mfa_enabled_at: Date | null;
      mfa_opted_out_at?: Date | null;
    }>;
    return {
      required: await this.platformRequired(),
      lockedByServer: this.platformLockedByServer(),
      actorVerified: actor.sessionMfa === true,
      admins: admins.map((a) => ({
        id: Number(a.id),
        email: a.email,
        fullName: a.full_name,
        mfaEnabled: !!a.mfa_enabled_at,
        optedOut: !!a.mfa_opted_out_at,
      })),
    };
  }

  public async setPlatformRequired(actor: AuthUser, required: boolean, ctx: AuditCtx) {
    if (actor.scope !== 'PLATFORM') throw new ForbiddenException('Platform administrators only.');
    this.assertStepUp(actor);
    if (!required && this.platformLockedByServer()) {
      throw new ForbiddenException(
        'Two-step sign-in for platform administrators is fixed on by the server configuration.',
      );
    }
    await this.db.query(
      `INSERT INTO platform_settings (setting_key, value, updated_by)
       VALUES (?, CAST(? AS JSON), ?)
       ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)`,
      [PLATFORM_SETTING, JSON.stringify(required), actor.id],
    );
    this.platformCache = null;
    this.audit.record({
      actorType: 'USER',
      actorId: String(actor.id),
      actorName: actor.fullName,
      actorRole: actor.roles[0] ?? null,
      action: 'MFA_POLICY_CHANGED',
      module: 'Platform',
      description: `Two-step sign-in for platform administrators turned ${required ? 'on' : 'off'}.`,
      resourceType: 'platform_settings',
      resourceId: PLATFORM_SETTING,
      afterState: { required },
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
    return this.getPlatformSecurity(actor);
  }

  // --------------------------------------------------------------------------
  // Audit + email
  // --------------------------------------------------------------------------

  private record(
    u: UserRow,
    ctx: AuditCtx,
    action: string,
    description: string,
    status: 'SUCCESS' | 'FAILED',
  ): void {
    this.audit.record({
      tenantId: u.tenant_id ?? null,
      actorType: 'USER',
      actorId: String(u.id),
      actorName: u.full_name,
      action,
      module: 'Security',
      description: `${description} (${u.email})`,
      resourceType: 'user',
      resourceId: String(u.id),
      status,
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
  }

  /** Records the event for the owner's notification bell. Never throws. */
  private event(
    u: { id: number },
    kind: SecurityNoticeKind,
    ctx: AuditCtx,
    opts: { detail?: string; byAdmin?: boolean; actorFamilyId?: number | null } = {},
  ): Promise<void> {
    return recordSecurityNotice(this.db, {
      userId: u.id,
      kind,
      detail: opts.detail ?? null,
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      byAdmin: opts.byAdmin,
      actorFamilyId: opts.actorFamilyId ?? null,
    });
  }

  /** Security notification to the account owner. Fire-and-forget; never blocks. */
  public notify(u: Pick<UserEntity, 'email' | 'full_name'>, subject: string, line: string): void {
    if (!this.mailer) return;
    const esc = (s: string) =>
      s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    const when = new Date().toUTCString();
    const text = `Hello ${u.full_name},\n\n${line}\n\nTime: ${when}\n\n— ${MFA_ISSUER} security`;
    const html = `<p>Hello ${esc(u.full_name)},</p><p>${esc(line)}</p><p style="color:#666">Time: ${esc(
      when,
    )}</p><p>— ${esc(MFA_ISSUER)} security</p>`;
    void this.mailer
      .send({ to: u.email, subject: `Security: ${subject}`, text, html })
      .catch(() => {
        /* a mail outage never blocks a security action */
      });
  }
}
