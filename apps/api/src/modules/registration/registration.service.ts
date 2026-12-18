/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Injectable,
  Inject,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  DatabaseClient,
  UserRepository,
  hashPassword,
  runInTransaction,
} from '@attendance/database';
import crypto from 'node:crypto';
import type { AppLogger } from '@attendance/logging';
import { LOGGER_TOKEN } from '../logging/logging.module.js';
import { TokensService } from '../tokens/tokens.service.js';
import { MailerService } from '../mailer/mailer.service.js';
import { SubdomainService } from '../subdomain/subdomain.service.js';
import { type TenantContext } from '../auth/auth.types.js';
import { revokeUserSessions } from '../auth/sessions.service.js';
import { recordSecurityNotice } from '../auth/security-notices.js';

/** Minimal transaction-connection shape (avoids a direct mysql2 type dependency). */
type Cx = { query(sql: string, params?: unknown[]): Promise<any> };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_TAKEN = 'An account with this email already exists. Try signing in.';
const GENERIC_OK = {
  ok: true,
  message: 'If that email is registered, a message has been sent. Please check your inbox.',
};

export interface RegisterDto extends Omit<TenantProfileFields, 'logoUrl'> {
  organizationName?: string;
  adminEmail?: string;
  adminFullName?: string;
  password?: string;
  tenantCode?: string;
  /** Desired workspace subdomain; auto-generated from the name when omitted. */
  subdomain?: string;
  timezone?: string;
}

export interface TenantProfileFields {
  businessType?: string;
  industry?: string;
  registrationNumber?: string;
  orgEmail?: string;
  phone?: string;
  website?: string;
  country?: string;
  address?: string;
  currency?: string;
  logoUrl?: string;
}

export interface ProvisionDto extends TenantProfileFields {
  organizationName?: string;
  adminEmail?: string;
  adminFullName?: string;
  tenantCode?: string;
  /** Desired workspace subdomain; auto-generated from the name when omitted. */
  subdomain?: string;
  timezone?: string;
  /** EMAIL (default): tenant verified when the admin accepts the invite.
   *  DIRECT: super admin verifies the tenant immediately (admin still invited). */
  verifyMethod?: 'EMAIL' | 'DIRECT';
  verificationNote?: string;
  /** The super-admin performing a DIRECT verification (recorded as verified_by). */
  verifiedByUserId?: number;
}

@Injectable()
export class RegistrationService {
  private readonly users: UserRepository;

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(LOGGER_TOKEN) private readonly logger: AppLogger,
    @Inject(TokensService) private readonly tokens: TokensService,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(SubdomainService) private readonly subdomains: SubdomainService,
  ) {
    this.users = new UserRepository(this.db);
  }

  // ---------------------------------------------------------------------------
  // Public self-serve registration
  // ---------------------------------------------------------------------------

  public async register(
    dto: RegisterDto,
  ): Promise<{ ok: true; email: string; workspace: string; message: string }> {
    // The platform "Public registration" switch (Platform → Settings) is enforced
    // here, not only hidden in the UI.
    if (!(await this.isRegistrationOpen())) {
      throw new ForbiddenException({
        message: 'New organization registration is currently closed.',
        error: 'REGISTRATION_CLOSED',
      });
    }
    const orgName = this.requireText(dto.organizationName, 'Organization name');
    const email = this.requireEmail(dto.adminEmail);
    const fullName = this.requireText(dto.adminFullName, 'Your name');
    const password = this.requirePassword(dto.password);
    const timezone = this.requireTimezone(dto.timezone);

    if (await this.users.findByEmail(email)) {
      throw new BadRequestException(EMAIL_TAKEN);
    }
    const passwordHash = await hashPassword(password);

    const { userId, workspace } = await this.withUniqueGuard(() =>
      runInTransaction(this.db, async (connection) => {
        const cx = connection as unknown as Cx;
        const created = await this.createTenantRow(
          cx,
          orgName,
          email,
          dto.tenantCode,
          'PENDING',
          dto.subdomain,
        );
        await this.applyTenantProfile(cx, created.id, { ...dto, logoUrl: undefined });
        await cx.query('UPDATE tenants SET timezone = ? WHERE id = ?', [timezone, created.id]);
        const orgId = await this.createRootOrg(cx, created.id, orgName, timezone);
        const uid = await this.createUser(cx, orgId, email, passwordHash, fullName, {
          mustChangePassword: false,
        });
        await this.assignRole(cx, uid, 'TENANT_ADMIN');
        return { userId: uid, workspace: created.subdomain };
      }),
    );

    // Send verification email (outside the tx; failure must not undo the signup).
    const token = await this.tokens.issue(userId, 'EMAIL_VERIFY');
    const link = this.mailer.url(`/verify-email?token=${encodeURIComponent(token)}`);
    const mail = this.mailer.buildVerification(fullName, link);
    await this.mailer.send({ ...mail, to: email });

    this.logger.info({ email }, 'Tenant self-registration created (pending verification)');
    return {
      ok: true,
      email,
      workspace,
      message: 'Account created. Check your email to verify and activate your workspace.',
    };
  }

  /** Whether self-serve registration is open (platform setting, default open). */
  public async isRegistrationOpen(): Promise<boolean> {
    const rows = (await this.db.query(
      'SELECT value FROM platform_settings WHERE setting_key = ? LIMIT 1',
      ['public_registration_enabled'],
    )) as Array<{ value: unknown }>;
    if (rows.length === 0) return true; // migration 022 seeds it 'true'
    const v = rows[0]!.value;
    return v === true || v === 1 || v === '1' || v === 'true';
  }

  // ---------------------------------------------------------------------------
  // Super-admin provisioning (invite the admin by email)
  // ---------------------------------------------------------------------------

  public async provision(
    dto: ProvisionDto,
    actor?: TenantContext,
  ): Promise<{ ok: true; tenantId: number; email: string }> {
    // Controller also gates with RequirePermissions('tenants.create'); this is a
    // defensive check so only a platform admin can provision tenants.
    if (actor && actor.scope !== 'PLATFORM') {
      throw new BadRequestException('Only a platform administrator can provision tenants.');
    }
    const orgName = this.requireText(dto.organizationName, 'Organization name');
    const email = this.requireEmail(dto.adminEmail);
    const fullName = this.requireText(dto.adminFullName, 'Admin name');

    if (await this.users.findByEmail(email)) {
      throw new BadRequestException('A user with this email already exists.');
    }
    // Placeholder password the invited admin replaces when accepting.
    const placeholder = await hashPassword(crypto.randomBytes(24).toString('base64url'));

    const { userId, tenantId } = await runInTransaction(this.db, async (connection) => {
      const cx = connection as unknown as Cx;
      const tid = await this.createTenant(
        cx,
        orgName,
        email,
        dto.tenantCode,
        'PENDING',
        dto.subdomain,
      );
      await this.applyTenantProfile(cx, tid, dto);
      const orgId = await this.createRootOrg(cx, tid, orgName, dto.timezone);
      const uid = await this.createUser(cx, orgId, email, placeholder, fullName, {
        mustChangePassword: true,
      });
      await this.assignRole(cx, uid, 'TENANT_ADMIN');
      return { userId: uid, tenantId: tid };
    });

    // Direct super-admin verification verifies the ORGANISATION immediately; the
    // admin is still invited and must set a password before they can sign in
    // (organisation verification is kept separate from admin account activation).
    if (dto.verifyMethod === 'DIRECT') {
      await this.db.query(
        `UPDATE tenants
           SET verification_status = 'VERIFIED', verification_method = 'DIRECT',
               verified_by = ?, verified_at = NOW(6), verification_note = ?,
               status = CASE WHEN status = 'PENDING' THEN 'ACTIVE' ELSE status END
         WHERE id = ?`,
        [dto.verifiedByUserId ?? null, dto.verificationNote ?? null, tenantId],
      );
    }

    const token = await this.tokens.issue(userId, 'INVITE');
    const link = this.mailer.url(`/accept-invite?token=${encodeURIComponent(token)}`);
    const mail = this.mailer.buildInvite(fullName, orgName, link);
    await this.mailer.send({ ...mail, to: email });

    this.logger.info({ email, tenantId }, 'Tenant provisioned by platform admin (invite sent)');
    return { ok: true, tenantId, email };
  }

  // ---------------------------------------------------------------------------
  // Token-driven flows
  // ---------------------------------------------------------------------------

  public async verifyEmail(token: string): Promise<{ ok: true; message: string }> {
    const userId = await this.tokens.consume('EMAIL_VERIFY', token);
    if (!userId) {
      throw new BadRequestException('This verification link is invalid or has expired.');
    }
    await this.users.markEmailVerified(userId);
    await this.activateTenantForUser(userId);
    this.logger.info({ userId }, 'Email verified; tenant activated');
    return { ok: true, message: 'Email verified. You can now sign in.' };
  }

  public async acceptInvite(
    token: string,
    newPassword?: string,
  ): Promise<{ ok: true; message: string }> {
    const password = this.requirePassword(newPassword);
    const userId = await this.tokens.consume('INVITE', token);
    if (!userId) {
      throw new BadRequestException('This invitation link is invalid or has expired.');
    }
    const passwordHash = await hashPassword(password);
    await this.users.update(userId, { passwordHash, mustChangePassword: false });
    await this.users.markEmailVerified(userId);
    await this.activateTenantForUser(userId);
    this.logger.info({ userId }, 'Invite accepted; password set; tenant activated');
    return { ok: true, message: 'Your account is ready. You can now sign in.' };
  }

  public async resendVerification(email: string): Promise<typeof GENERIC_OK> {
    const normalized = (email || '').trim().toLowerCase();
    const user = normalized ? await this.users.findByEmail(normalized) : null;
    // Only (re)send when the account exists and is not yet verified.
    if (user && user.email_verified_at == null) {
      const token = await this.tokens.issue(user.id, 'EMAIL_VERIFY');
      const link = this.mailer.url(`/verify-email?token=${encodeURIComponent(token)}`);
      const mail = this.mailer.buildVerification(user.full_name, link);
      await this.mailer.send({ ...mail, to: user.email });
    }
    return GENERIC_OK;
  }

  public async forgotPassword(email: string): Promise<typeof GENERIC_OK> {
    const normalized = (email || '').trim().toLowerCase();
    const user = normalized ? await this.users.findByEmail(normalized) : null;
    if (user && String(user.status).toUpperCase() === 'ACTIVE') {
      const token = await this.tokens.issue(user.id, 'PASSWORD_RESET');
      const link = this.mailer.url(`/reset-password?token=${encodeURIComponent(token)}`);
      const mail = this.mailer.buildPasswordReset(user.full_name, link);
      await this.mailer.send({ ...mail, to: user.email });
    }
    // Always generic — never reveals whether the email exists.
    return GENERIC_OK;
  }

  public async resetPassword(
    token: string,
    newPassword?: string,
  ): Promise<{ ok: true; message: string }> {
    const password = this.requirePassword(newPassword);
    const userId = await this.tokens.consume('PASSWORD_RESET', token);
    if (!userId) {
      throw new BadRequestException('This reset link is invalid or has expired.');
    }
    const passwordHash = await hashPassword(password);
    await this.users.update(userId, { passwordHash, mustChangePassword: false });
    // Whoever knew the old password is signed out everywhere.
    await revokeUserSessions(this.db, userId, 'PASSWORD_RESET');
    await recordSecurityNotice(this.db, { userId, kind: 'PASSWORD_RESET' });
    this.logger.info({ userId }, 'Password reset via token');
    return { ok: true, message: 'Your password has been updated. You can now sign in.' };
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private async activateTenantForUser(userId: number): Promise<void> {
    const rows = (await this.db.query(
      `SELECT o.tenant_id AS tenant_id
       FROM users u JOIN organizations o ON o.id = u.organization_id
       WHERE u.id = ? LIMIT 1`,
      [userId],
    )) as Array<{ tenant_id: number | null }>;
    const tenantId = rows[0]?.tenant_id;
    if (tenantId != null) {
      // Activate the tenant and, unless it was already verified (e.g. DIRECT by a
      // super admin), record this as EMAIL verification. MySQL applies SET
      // assignments left to right (each sees the previous ones), so
      // verification_status must be assigned LAST — otherwise the method and
      // timestamp checks already see 'VERIFIED' and are skipped.
      await this.db.query(
        `UPDATE tenants
           SET status = CASE WHEN status = 'PENDING' THEN 'ACTIVE' ELSE status END,
               verification_method = CASE WHEN verification_status IN ('UNVERIFIED','PENDING')
                 THEN 'EMAIL' ELSE verification_method END,
               verified_at = CASE WHEN verification_status IN ('UNVERIFIED','PENDING')
                 THEN NOW(6) ELSE verified_at END,
               verification_status = CASE WHEN verification_status IN ('UNVERIFIED','PENDING')
                 THEN 'VERIFIED' ELSE verification_status END
         WHERE id = ?`,
        [tenantId],
      );
    }
  }

  /** Writes the optional organisation-profile fields onto a tenant (within a tx). */
  private async applyTenantProfile(
    cx: Cx,
    tenantId: number,
    p: TenantProfileFields,
  ): Promise<void> {
    const map: Array<[string, unknown]> = [
      ['business_type', p.businessType],
      ['industry', p.industry],
      ['registration_number', p.registrationNumber],
      ['org_email', p.orgEmail],
      ['phone', p.phone],
      ['website', p.website],
      ['country', p.country],
      ['address', p.address],
      ['currency', p.currency],
      ['logo_url', p.logoUrl],
    ];
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [col, val] of map) {
      if (val !== undefined && String(val).trim() !== '') {
        sets.push(`${col} = ?`);
        params.push(String(val).trim());
      }
    }
    if (sets.length === 0) return;
    params.push(tenantId);
    await cx.query(`UPDATE tenants SET ${sets.join(', ')} WHERE id = ?`, params);
  }

  private async createTenant(
    cx: Cx,
    name: string,
    contactEmail: string,
    code: string | undefined,
    status: string,
    desiredSubdomain?: string,
  ): Promise<number> {
    return (await this.createTenantRow(cx, name, contactEmail, code, status, desiredSubdomain)).id;
  }

  private async createTenantRow(
    cx: Cx,
    name: string,
    contactEmail: string,
    code: string | undefined,
    status: string,
    desiredSubdomain?: string,
  ): Promise<{ id: number; subdomain: string }> {
    const tenantCode = await this.uniqueCode(cx, 'tenants', code || this.slug(name), 'TENANT');
    const subdomain = await this.resolveSubdomain(cx, name, desiredSubdomain);
    const [res] = await cx.query(
      'INSERT INTO tenants (code, name, contact_email, status, subdomain) VALUES (?, ?, ?, ?, ?)',
      [tenantCode, name, contactEmail, status, subdomain],
    );
    return { id: (res as any).insertId as number, subdomain };
  }

  /**
   * Two simultaneous sign-ups can both pass the pre-checks; the unique indexes
   * then reject the loser (and the transaction rolls back). Map that to the same
   * friendly 400 instead of a 500.
   */
  private async withUniqueGuard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      const e = err as { code?: string; message?: string };
      if (e?.code === 'ER_DUP_ENTRY') {
        const msg = String(e.message ?? '');
        if (msg.includes('uq_users_email')) throw new BadRequestException(EMAIL_TAKEN);
        if (msg.includes('uq_tenant_subdomain')) {
          throw new BadRequestException('That workspace address is already taken.');
        }
        throw new BadRequestException('This organization could not be registered. Please retry.');
      }
      throw err;
    }
  }

  /**
   * Resolves the tenant's subdomain within the provisioning transaction: honors
   * a requested address (validated + availability-checked, errors if taken) or
   * auto-generates a unique one from the name when none was chosen.
   */
  private async resolveSubdomain(cx: Cx, name: string, desired?: string): Promise<string> {
    const wanted = (desired ?? '').trim();
    if (!wanted) return this.uniqueSubdomain(cx, name);
    const normalized = this.subdomains.validate(wanted); // throws on invalid/reserved
    const [rows] = await cx.query('SELECT id FROM tenants WHERE subdomain = ? LIMIT 1', [
      normalized,
    ]);
    if ((rows as unknown[]).length > 0) {
      throw new BadRequestException('That workspace address is already taken.');
    }
    return normalized;
  }

  /**
   * Mints a unique, valid, non-reserved subdomain inside the provisioning
   * transaction (so it rolls back cleanly with the tenant). Mirrors uniqueCode
   * but checks the `tenants.subdomain` column and the reserved-name list.
   */
  private async uniqueSubdomain(cx: Cx, name: string): Promise<string> {
    let base = this.subdomains.slugify(name);
    if (base.length < 2) base = 'tenant';
    base = base.slice(0, 55).replace(/-+$/g, '');
    let candidate = base;
    for (let i = 2; i < 1000; i++) {
      const reserved = this.subdomains.isReserved(candidate);
      if (!reserved) {
        const [rows] = await cx.query('SELECT id FROM tenants WHERE subdomain = ? LIMIT 1', [
          candidate,
        ]);
        if ((rows as unknown[]).length === 0) return candidate;
      }
      candidate = `${base}-${i}`;
    }
    return `${base}-${crypto.randomBytes(3).toString('hex')}`.slice(0, 63);
  }

  private async createRootOrg(
    cx: Cx,
    tenantId: number,
    name: string,
    timezone: string | undefined,
  ): Promise<number> {
    const code = await this.uniqueCode(cx, 'organizations', this.slug(name), 'ORG');
    const [res] = await cx.query(
      `INSERT INTO organizations (tenant_id, parent_id, code, name, timezone, status)
       VALUES (?, NULL, ?, ?, ?, 'ACTIVE')`,
      [tenantId, code, name, timezone || 'UTC'],
    );
    return (res as any).insertId as number;
  }

  private async createUser(
    cx: Cx,
    organizationId: number,
    email: string,
    passwordHash: string,
    fullName: string,
    opts: { mustChangePassword: boolean },
  ): Promise<number> {
    const [res] = await cx.query(
      `INSERT INTO users (organization_id, email, password_hash, full_name, status, email_verified_at, must_change_password)
       VALUES (?, ?, ?, ?, 'ACTIVE', NULL, ?)`,
      [organizationId, email, passwordHash, fullName, opts.mustChangePassword ? 1 : 0],
    );
    return (res as any).insertId as number;
  }

  private async assignRole(cx: Cx, userId: number, roleCode: string): Promise<void> {
    // Only the platform-managed system role — never a same-coded tenant role.
    const [rows] = await cx.query(
      'SELECT id FROM roles WHERE code = ? AND is_system = 1 AND organization_id IS NULL LIMIT 1',
      [roleCode],
    );
    const roleId = (rows as Array<{ id: number }>)[0]?.id;
    if (!roleId) throw new NotFoundException(`Role ${roleCode} is not seeded.`);
    await cx.query('INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [
      userId,
      roleId,
    ]);
  }

  /** Builds a unique CODE within a table from a slug base, appending -2, -3… on clash. */
  private async uniqueCode(
    cx: Cx,
    table: 'tenants' | 'organizations',
    base: string,
    prefix: string,
  ): Promise<string> {
    const root = `${prefix}-${base}`.slice(0, 48).replace(/-+$/, '');
    let candidate = root;
    for (let i = 2; i < 1000; i++) {
      const [rows] = await cx.query(`SELECT id FROM ${table} WHERE code = ? LIMIT 1`, [candidate]);
      if ((rows as unknown[]).length === 0) return candidate;
      candidate = `${root}-${i}`;
    }
    // Extremely unlikely; fall back to a random suffix.
    return `${root}-${crypto.randomBytes(3).toString('hex')}`;
  }

  private slug(name: string): string {
    return (
      name
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'ORG'
    );
  }

  private requireText(v: string | undefined, label: string): string {
    const t = (v ?? '').trim();
    if (!t) throw new BadRequestException(`${label} is required.`);
    if (t.length > 255) throw new BadRequestException(`${label} is too long.`);
    return t;
  }

  private requireEmail(v: string | undefined): string {
    const t = (v ?? '').trim().toLowerCase();
    if (!t || !EMAIL_RE.test(t)) throw new BadRequestException('A valid email is required.');
    return t;
  }

  /** An IANA time zone the runtime knows (default UTC). */
  private requireTimezone(v: string | undefined): string {
    const tz = (v ?? '').trim() || 'UTC';
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
    } catch {
      throw new BadRequestException('Choose a valid time zone.');
    }
    return tz;
  }

  private requirePassword(v: string | undefined): string {
    const t = v ?? '';
    if (t.length < 8) throw new BadRequestException('Password must be at least 8 characters.');
    return t;
  }
}
