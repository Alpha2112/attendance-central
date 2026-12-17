/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Injectable,
  Inject,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { DatabaseClient } from '@attendance/database';
import type { AppLogger } from '@attendance/logging';
import { LOGGER_TOKEN } from '../logging/logging.module.js';
import { AuditService } from '../audit/audit.service.js';
import { RegistrationService } from '../registration/registration.service.js';
import { TokensService } from '../tokens/tokens.service.js';
import { MailerService } from '../mailer/mailer.service.js';
import { SubdomainService } from '../subdomain/subdomain.service.js';
import { type AuthUser } from '../auth/auth.types.js';
import {
  type TenantListFilters,
  type ProvisionTenantDto,
  type VerifyTenantDto,
  type LifecycleAction,
  type BulkTenantDto,
} from './dto/tenant-management.dto.js';
import { tenantAdminRoleMatch } from '../roles/tenant-admin-role.js';

/**
 * Platform-admin Tenant Management console (SaaS Phase 2.5).
 *
 * Every method is confined to PLATFORM scope (super admin) and every state
 * change is written to the audit trail. Tenant verification is tracked
 * separately from the admin account's email verification (see RegistrationService).
 * Subscription-derived data (plans, limits, trial/expiry) is deferred to Phase 3
 * and surfaced here as explicit placeholders.
 */
@Injectable()
export class TenantManagementService {
  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(LOGGER_TOKEN) private readonly logger: AppLogger,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RegistrationService) private readonly registration: RegistrationService,
    @Inject(TokensService) private readonly tokens: TokensService,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(SubdomainService) private readonly subdomains: SubdomainService,
  ) {}

  private assertPlatform(user: AuthUser): void {
    if (user.scope !== 'PLATFORM') {
      throw new ForbiddenException('Only a platform administrator can manage tenants.');
    }
  }

  private recordAudit(
    user: AuthUser,
    action: string,
    tenantId: number,
    description: string,
    before?: unknown,
    after?: unknown,
  ): void {
    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      actorRole: user.roles?.[0] ?? null,
      action,
      module: 'Platform Administration',
      description,
      resourceType: 'tenant',
      resourceId: String(tenantId),
      beforeState: before ?? null,
      afterState: after ?? null,
      status: 'SUCCESS',
    });
  }

  private async tenantRow(id: number): Promise<any> {
    const rows = (await this.db.query('SELECT * FROM tenants WHERE id = ? LIMIT 1', [id])) as any[];
    if (!rows[0]) throw new NotFoundException(`Tenant ${id} not found`);
    return rows[0];
  }

  // --------------------------------------------------------------------------
  // Subdomain / domain management (Tenant Workspaces Phase A)
  // --------------------------------------------------------------------------

  /** Checks whether a subdomain is valid + free (optionally excluding a tenant). */
  public async checkSubdomain(
    user: AuthUser,
    value: string,
    excludeTenantId?: number,
  ): Promise<{ available: boolean; normalized: string | null; reason?: string }> {
    this.assertPlatform(user);
    let normalized: string;
    try {
      normalized = this.subdomains.validate(value);
    } catch (err) {
      return {
        available: false,
        normalized: null,
        reason: err instanceof Error ? err.message : 'Invalid subdomain.',
      };
    }
    const available = await this.subdomains.isAvailable(normalized, excludeTenantId);
    return {
      available,
      normalized,
      reason: available ? undefined : 'That subdomain is already taken.',
    };
  }

  /** Sets or changes a tenant's subdomain (super-admin), fully audited. */
  public async setSubdomain(
    user: AuthUser,
    tenantId: number,
    value: string,
  ): Promise<{ ok: true; tenantId: number; subdomain: string }> {
    this.assertPlatform(user);
    const tenant = await this.tenantRow(tenantId);
    const normalized = this.subdomains.validate(value);
    if (!(await this.subdomains.isAvailable(normalized, tenantId))) {
      throw new BadRequestException('That subdomain is already taken.');
    }
    const before = tenant.subdomain ?? null;
    if (before === normalized) {
      return { ok: true, tenantId, subdomain: normalized };
    }
    await this.db.query('UPDATE tenants SET subdomain = ? WHERE id = ?', [normalized, tenantId]);
    this.recordAudit(
      user,
      'TENANT_SUBDOMAIN_CHANGED',
      tenantId,
      `Changed subdomain for "${tenant.name}" from ${before ?? '(none)'} to ${normalized}.`,
      { subdomain: before },
      { subdomain: normalized },
    );
    return { ok: true, tenantId, subdomain: normalized };
  }

  // --------------------------------------------------------------------------
  // Custom domains (Tenant Workspaces Phase E) — DNS ownership verification.
  // TLS cert issuance for the domain is an edge/ops concern, not handled here.
  // --------------------------------------------------------------------------

  private static readonly DOMAIN_RE =
    /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  /** DNS label prefix the tenant adds a TXT record under to prove ownership. */
  private static readonly VERIFY_PREFIX = '_techive-verify';

  /** TXT lookup, wrapped so it is easy to stub in tests; never throws. */
  protected async lookupTxt(name: string): Promise<string[]> {
    try {
      const records = await resolveTxt(name);
      return records.map((chunks) => chunks.join(''));
    } catch {
      return [];
    }
  }

  private normalizeDomain(domain: string): string {
    const d = (domain || '').trim().toLowerCase().replace(/\.$/, '');
    if (!TenantManagementService.DOMAIN_RE.test(d)) {
      throw new BadRequestException(
        'Enter a valid fully-qualified domain (e.g. attendance.acme.com).',
      );
    }
    return d;
  }

  /** Registers (or replaces) a tenant's custom domain and returns the DNS record to add. */
  public async setCustomDomain(
    user: AuthUser,
    tenantId: number,
    domain: string,
  ): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    const tenant = await this.tenantRow(tenantId);
    const normalized = this.normalizeDomain(domain);

    const clash = (await this.db.query(
      'SELECT id FROM tenants WHERE custom_domain = ? AND id <> ? LIMIT 1',
      [normalized, tenantId],
    )) as any[];
    if (clash[0])
      throw new BadRequestException('That domain is already assigned to another tenant.');

    const token = `techive-verify=${randomBytes(16).toString('hex')}`;
    await this.db.query(
      `UPDATE tenants
          SET custom_domain = ?, custom_domain_status = 'PENDING',
              custom_domain_token = ?, custom_domain_verified_at = NULL
        WHERE id = ?`,
      [normalized, token, tenantId],
    );
    this.recordAudit(
      user,
      'TENANT_CUSTOM_DOMAIN_SET',
      tenantId,
      `Set custom domain ${normalized} for "${tenant.name}" (pending verification).`,
      { customDomain: tenant.custom_domain ?? null },
      { customDomain: normalized },
    );
    return {
      ok: true,
      domain: normalized,
      status: 'PENDING',
      dnsRecord: {
        type: 'TXT',
        name: `${TenantManagementService.VERIFY_PREFIX}.${normalized}`,
        value: token,
      },
      cnameHint: 'Point the domain (CNAME/ALIAS) at the platform ingress once verified.',
    };
  }

  /** Checks the DNS TXT record and marks the domain VERIFIED or FAILED. */
  public async verifyCustomDomain(
    user: AuthUser,
    tenantId: number,
  ): Promise<{ ok: boolean; status: string; verified: boolean }> {
    this.assertPlatform(user);
    const tenant = await this.tenantRow(tenantId);
    const domain = tenant.custom_domain as string | null;
    const token = tenant.custom_domain_token as string | null;
    if (!domain || !token) {
      throw new BadRequestException('No custom domain is pending verification for this tenant.');
    }
    const name = `${TenantManagementService.VERIFY_PREFIX}.${domain}`;
    const txt = await this.lookupTxt(name);
    const verified = txt.includes(token);
    const status = verified ? 'VERIFIED' : 'FAILED';
    await this.db.query(
      `UPDATE tenants SET custom_domain_status = ?, custom_domain_verified_at = ? WHERE id = ?`,
      [status, verified ? new Date() : null, tenantId],
    );
    this.recordAudit(
      user,
      verified ? 'TENANT_CUSTOM_DOMAIN_VERIFIED' : 'TENANT_CUSTOM_DOMAIN_VERIFY_FAILED',
      tenantId,
      `Custom domain ${domain} ownership ${verified ? 'verified' : 'verification failed'}.`,
    );
    return { ok: true, status, verified };
  }

  /** Activates a VERIFIED custom domain so it becomes routable. */
  public async activateCustomDomain(
    user: AuthUser,
    tenantId: number,
  ): Promise<{ ok: true; status: string }> {
    this.assertPlatform(user);
    const tenant = await this.tenantRow(tenantId);
    if (tenant.custom_domain_status !== 'VERIFIED' && tenant.custom_domain_status !== 'ACTIVE') {
      throw new BadRequestException('Verify domain ownership before activating.');
    }
    await this.db.query(`UPDATE tenants SET custom_domain_status = 'ACTIVE' WHERE id = ?`, [
      tenantId,
    ]);
    this.recordAudit(
      user,
      'TENANT_CUSTOM_DOMAIN_ACTIVATED',
      tenantId,
      `Custom domain ${tenant.custom_domain} activated — workspace now reachable there.`,
    );
    return { ok: true, status: 'ACTIVE' };
  }

  /** Removes a tenant's custom domain entirely. */
  public async removeCustomDomain(user: AuthUser, tenantId: number): Promise<{ ok: true }> {
    this.assertPlatform(user);
    const tenant = await this.tenantRow(tenantId);
    await this.db.query(
      `UPDATE tenants
          SET custom_domain = NULL, custom_domain_status = 'NONE',
              custom_domain_token = NULL, custom_domain_verified_at = NULL
        WHERE id = ?`,
      [tenantId],
    );
    this.recordAudit(
      user,
      'TENANT_CUSTOM_DOMAIN_REMOVED',
      tenantId,
      `Removed custom domain ${tenant.custom_domain ?? '(none)'} from "${tenant.name}".`,
      { customDomain: tenant.custom_domain ?? null },
      { customDomain: null },
    );
    return { ok: true };
  }

  // --------------------------------------------------------------------------
  // Dashboard
  // --------------------------------------------------------------------------

  public async dashboardStats(user: AuthUser): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    const rows = (await this.db.query(
      `SELECT
         COUNT(*) AS total,
         SUM(status = 'ACTIVE') AS active,
         SUM(status = 'PENDING') AS pending,
         SUM(status = 'SUSPENDED') AS suspended,
         SUM(status = 'ARCHIVED') AS archived,
         SUM(verification_status = 'UNVERIFIED') AS unverified,
         SUM(verification_status = 'PENDING') AS pending_verification,
         SUM(verification_status = 'REJECTED') AS rejected,
         SUM(created_at >= DATE_SUB(NOW(6), INTERVAL 7 DAY)) AS recent7,
         SUM(created_at >= DATE_SUB(NOW(6), INTERVAL 30 DAY)) AS recent30
       FROM tenants`,
    )) as any[];
    const a = rows[0] ?? {};
    const n = (v: unknown) => Number(v ?? 0);

    // Subscription-derived counts (Phase 3). "Usable until" = grace_until or period end.
    const subRows = (await this.db.query(
      `SELECT
         SUM(status = 'TRIAL') AS trial,
         SUM(COALESCE(grace_until, current_period_end) IS NOT NULL
             AND COALESCE(grace_until, current_period_end) < NOW(6)) AS expired,
         SUM(COALESCE(grace_until, current_period_end) >= NOW(6)
             AND COALESCE(grace_until, current_period_end) < DATE_ADD(NOW(6), INTERVAL 7 DAY)) AS approaching
       FROM subscriptions`,
    )) as any[];
    const sub = subRows[0] ?? {};

    return {
      total: n(a.total),
      active: n(a.active),
      pending: n(a.pending),
      suspended: n(a.suspended),
      archived: n(a.archived),
      unverified: n(a.unverified),
      pendingVerification: n(a.pending_verification),
      rejected: n(a.rejected),
      recentlyRegistered: n(a.recent7),
      recent30d: n(a.recent30),
      subscriptionAvailable: true,
      trial: n(sub.trial),
      expired: n(sub.expired),
      approachingExpiration: n(sub.approaching),
    };
  }

  // --------------------------------------------------------------------------
  // List
  // --------------------------------------------------------------------------

  public async list(
    user: AuthUser,
    filters: TenantListFilters,
  ): Promise<{ items: any[]; total: number }> {
    this.assertPlatform(user);
    const where: string[] = [];
    const params: unknown[] = [];

    if (filters.search) {
      const like = `%${filters.search.trim()}%`;
      where.push(
        '(t.name LIKE ? OR t.code LIKE ? OR t.contact_email LIKE ? OR t.org_email LIKE ?)',
      );
      params.push(like, like, like, like);
    }
    if (filters.status) {
      where.push('t.status = ?');
      params.push(filters.status.toUpperCase());
    }
    if (filters.verification) {
      where.push('t.verification_status = ?');
      params.push(filters.verification.toUpperCase());
    }
    if (filters.from) {
      where.push('t.created_at >= ?');
      params.push(`${filters.from} 00:00:00`);
    }
    if (filters.to) {
      where.push('t.created_at <= ?');
      params.push(`${filters.to} 23:59:59`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const sortCol =
      filters.sort === 'name' ? 't.name' : filters.sort === 'status' ? 't.status' : 't.created_at';
    const dir = filters.dir === 'asc' ? 'ASC' : 'DESC';
    const limit = Math.min(Math.max(filters.limit ?? 25, 1), 200);
    const offset = Math.max(filters.offset ?? 0, 0);

    const countRows = (await this.db.query(
      `SELECT COUNT(*) AS n FROM tenants t ${whereSql}`,
      params,
    )) as Array<{ n: number }>;
    const total = Number(countRows[0]?.n ?? 0);

    const rows = (await this.db.query(
      `SELECT t.id, t.code, t.name, t.status, t.verification_status, t.verification_method,
              t.subdomain, t.custom_domain, t.custom_domain_status, t.custom_domain_token,
              t.contact_email, t.country, t.industry, t.created_at,
              (SELECT COUNT(*) FROM organizations o WHERE o.tenant_id = t.id) AS org_count,
              (SELECT COUNT(*) FROM users u JOIN organizations o2 ON o2.id = u.organization_id
                 WHERE o2.tenant_id = t.id) AS user_count,
              (SELECT COUNT(*) FROM devices d WHERE d.tenant_id = t.id) AS device_count
       FROM tenants t ${whereSql}
       ORDER BY ${sortCol} ${dir}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    )) as any[];

    const items = rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      status: r.status,
      verificationStatus: r.verification_status,
      verificationMethod: r.verification_method,
      subdomain: r.subdomain ?? null,
      customDomain: r.custom_domain ?? null,
      customDomainStatus: r.custom_domain_status ?? 'NONE',
      customDomainToken: r.custom_domain_token ?? null,
      contactEmail: r.contact_email,
      country: r.country,
      industry: r.industry,
      orgCount: Number(r.org_count ?? 0),
      userCount: Number(r.user_count ?? 0),
      deviceCount: Number(r.device_count ?? 0),
      createdAt: r.created_at,
    }));
    return { items, total };
  }

  // --------------------------------------------------------------------------
  // Detail
  // --------------------------------------------------------------------------

  public async getDetail(user: AuthUser, id: number): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    const t = await this.tenantRow(id);

    const verifiedByRows = t.verified_by
      ? ((await this.db.query('SELECT full_name, email FROM users WHERE id = ? LIMIT 1', [
          t.verified_by,
        ])) as any[])
      : [];

    const [orgs, users, devices, punch, webhooks, history] = await Promise.all([
      this.db.query(
        'SELECT id, code, name, status, parent_id FROM organizations WHERE tenant_id = ? ORDER BY name',
        [id],
      ),
      this.db.query(
        `SELECT u.id, u.email, u.full_name, u.status, u.email_verified_at, u.last_login_at,
                GROUP_CONCAT(r.code) AS roles
         FROM users u JOIN organizations o ON o.id = u.organization_id
         LEFT JOIN user_roles ur ON ur.user_id = u.id
         LEFT JOIN roles r ON r.id = ur.role_id
         WHERE o.tenant_id = ? GROUP BY u.id ORDER BY u.created_at ASC`,
        [id],
      ),
      this.db.query(
        'SELECT id, device_code, name, vendor, status, last_seen_at FROM devices WHERE tenant_id = ? ORDER BY id DESC LIMIT 100',
        [id],
      ),
      this.db.query(
        `SELECT COUNT(*) AS total,
                SUM(created_at >= DATE_SUB(NOW(6), INTERVAL 30 DAY)) AS last30
         FROM attendance_logs WHERE tenant_id = ?`,
        [id],
      ),
      this.db.query(
        'SELECT id, name, target_type, endpoint_url, status FROM integrations WHERE tenant_id = ? ORDER BY id DESC',
        [id],
      ),
      this.db.query(
        `SELECT action, actor_name, description, status, created_at
         FROM audit_logs WHERE resource_type = 'tenant' AND resource_id = ?
         ORDER BY created_at DESC LIMIT 100`,
        [String(id)],
      ),
    ]);
    const p = (punch as any[])[0] ?? {};

    return {
      id: t.id,
      code: t.code,
      name: t.name,
      status: t.status,
      profile: {
        businessType: t.business_type,
        industry: t.industry,
        registrationNumber: t.registration_number,
        contactEmail: t.contact_email,
        orgEmail: t.org_email,
        phone: t.phone,
        website: t.website,
        country: t.country,
        address: t.address,
        timezone: t.timezone,
        currency: t.currency,
        logoUrl: t.logo_url,
      },
      verification: {
        status: t.verification_status,
        method: t.verification_method,
        verifiedAt: t.verified_at,
        verifiedBy: verifiedByRows[0]?.full_name ?? null,
        verifiedByEmail: verifiedByRows[0]?.email ?? null,
        note: t.verification_note,
      },
      lifecycle: {
        suspendedAt: t.suspended_at,
        archivedAt: t.archived_at,
        createdAt: t.created_at,
      },
      domain: {
        subdomain: t.subdomain ?? null,
        customDomain: t.custom_domain ?? null,
        customDomainStatus: t.custom_domain_status ?? 'NONE',
        customDomainToken: t.custom_domain_token ?? null,
      },
      organizations: orgs,
      users,
      devices,
      punchStats: { total: Number(p.total ?? 0), last30d: Number(p.last30 ?? 0) },
      webhooks,
      history,
      // Phase 3 placeholders:
      subscription: { available: false },
      entitlements: { available: false },
      usage: { available: false },
    };
  }

  // --------------------------------------------------------------------------
  // Provision (delegates to RegistrationService, then audits)
  // --------------------------------------------------------------------------

  public async provision(
    user: AuthUser,
    dto: ProvisionTenantDto,
  ): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    const res = await this.registration.provision(
      {
        ...dto,
        verifiedByUserId: user.id,
      },
      {
        userId: user.id,
        organizationId: user.organizationId,
        tenantId: user.tenantId,
        scope: user.scope,
      },
    );
    this.recordAudit(
      user,
      'TENANT_PROVISIONED',
      res.tenantId,
      `Provisioned tenant "${dto.organizationName}" (admin ${dto.adminEmail}; verification ${
        dto.verifyMethod === 'DIRECT' ? 'DIRECT' : 'EMAIL'
      }).`,
      null,
      { verifyMethod: dto.verifyMethod ?? 'EMAIL' },
    );
    return res;
  }

  // --------------------------------------------------------------------------
  // Verification (direct super-admin verify / reject)
  // --------------------------------------------------------------------------

  public async verify(
    user: AuthUser,
    id: number,
    dto: VerifyTenantDto,
  ): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    const t = await this.tenantRow(id);
    const decision = dto.decision === 'REJECT' ? 'REJECT' : 'VERIFY';

    if (decision === 'VERIFY') {
      await this.db.query(
        `UPDATE tenants SET verification_status = 'VERIFIED', verification_method = 'DIRECT',
           verified_by = ?, verified_at = NOW(6), verification_note = ?,
           status = CASE WHEN status = 'PENDING' THEN 'ACTIVE' ELSE status END
         WHERE id = ?`,
        [user.id, dto.note ?? null, id],
      );
    } else {
      await this.db.query(
        `UPDATE tenants SET verification_status = 'REJECTED', verified_by = ?, verified_at = NOW(6),
           verification_note = ? WHERE id = ?`,
        [user.id, dto.note ?? null, id],
      );
    }
    this.recordAudit(
      user,
      decision === 'VERIFY' ? 'TENANT_VERIFIED' : 'TENANT_REJECTED',
      id,
      `${decision === 'VERIFY' ? 'Directly verified' : 'Rejected'} tenant "${t.name}"${
        dto.note ? ` — ${dto.note}` : ''
      }.`,
      { verification_status: t.verification_status },
      { verification_status: decision === 'VERIFY' ? 'VERIFIED' : 'REJECTED', method: 'DIRECT' },
    );
    return this.getDetail(user, id);
  }

  // --------------------------------------------------------------------------
  // Lifecycle
  // --------------------------------------------------------------------------

  public async setLifecycle(
    user: AuthUser,
    id: number,
    action: LifecycleAction,
    note?: string,
  ): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    const t = await this.tenantRow(id);
    let sql: string;
    switch (action) {
      case 'suspend':
        sql = "UPDATE tenants SET status = 'SUSPENDED', suspended_at = NOW(6) WHERE id = ?";
        break;
      case 'activate':
      case 'reactivate':
        sql = "UPDATE tenants SET status = 'ACTIVE', suspended_at = NULL WHERE id = ?";
        break;
      case 'archive':
        sql = "UPDATE tenants SET status = 'ARCHIVED', archived_at = NOW(6) WHERE id = ?";
        break;
      default:
        throw new BadRequestException(`Unknown lifecycle action: ${action}`);
    }
    await this.db.query(sql, [id]);
    this.recordAudit(
      user,
      `TENANT_${action.toUpperCase()}`,
      id,
      `${action[0]!.toUpperCase()}${action.slice(1)}d tenant "${t.name}"${note ? ` — ${note}` : ''}.`,
      { status: t.status },
      { action },
    );
    return this.getDetail(user, id);
  }

  // --------------------------------------------------------------------------
  // Reset the admin invitation
  // --------------------------------------------------------------------------

  /**
   * Directly verify the email of the tenant's administrator(s) — a super-admin
   * override so the admin can sign in without clicking the email link. Distinct
   * from tenant (organization) verification. Audited.
   */
  public async verifyAdminEmail(
    user: AuthUser,
    id: number,
  ): Promise<{ ok: true; verified: number }> {
    this.assertPlatform(user);
    const t = await this.tenantRow(id);
    const res = (await this.db.query(
      `UPDATE users u
         JOIN organizations o ON o.id = u.organization_id
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id
       SET u.email_verified_at = COALESCE(u.email_verified_at, NOW(6))
       WHERE o.tenant_id = ? AND ${tenantAdminRoleMatch('r')}`,
      [id],
    )) as any;
    const verified = Number(res?.affectedRows ?? 0);
    this.recordAudit(
      user,
      'TENANT_ADMIN_EMAIL_VERIFIED',
      id,
      `Directly verified the administrator email for tenant "${t.name}".`,
    );
    return { ok: true, verified };
  }

  /** Verify or un-verify a single user's email within a tenant (super-admin override). */
  public async setUserEmailVerified(
    user: AuthUser,
    tenantId: number,
    userId: number,
    verified: boolean,
  ): Promise<{ ok: true; email: string; verified: boolean }> {
    this.assertPlatform(user);
    if (!verified && userId === user.id) {
      throw new BadRequestException('You cannot un-verify your own account.');
    }
    await this.tenantRow(tenantId);
    const rows = (await this.db.query(
      `SELECT u.id, u.email FROM users u
         JOIN organizations o ON o.id = u.organization_id
       WHERE u.id = ? AND o.tenant_id = ? LIMIT 1`,
      [userId, tenantId],
    )) as any[];
    const target = rows[0];
    if (!target) throw new NotFoundException('User not found in this tenant.');

    await this.db.query(
      verified
        ? 'UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW(6)) WHERE id = ?'
        : 'UPDATE users SET email_verified_at = NULL WHERE id = ?',
      [userId],
    );
    this.recordAudit(
      user,
      verified ? 'USER_EMAIL_VERIFIED' : 'USER_EMAIL_UNVERIFIED',
      tenantId,
      `${verified ? 'Verified' : 'Un-verified'} email for ${target.email}${verified ? '' : ' (login blocked until re-verified)'}.`,
    );
    return { ok: true, email: target.email, verified };
  }

  public async resetInvite(user: AuthUser, id: number): Promise<{ ok: true; email: string }> {
    this.assertPlatform(user);
    const t = await this.tenantRow(id);
    const rows = (await this.db.query(
      `SELECT u.id, u.email, u.full_name FROM users u
         JOIN organizations o ON o.id = u.organization_id
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id
       WHERE o.tenant_id = ? AND ${tenantAdminRoleMatch('r')}
       ORDER BY u.created_at ASC LIMIT 1`,
      [id],
    )) as any[];
    const admin = rows[0];
    if (!admin) throw new NotFoundException('This tenant has no administrator to re-invite.');

    const token = await this.tokens.issue(admin.id, 'INVITE');
    const link = this.mailer.url(`/accept-invite?token=${encodeURIComponent(token)}`);
    const mail = this.mailer.buildInvite(admin.full_name, t.name, link);
    await this.mailer.send({ ...mail, to: admin.email });
    this.recordAudit(user, 'TENANT_ADMIN_REINVITED', id, `Re-sent admin invite to ${admin.email}.`);
    return { ok: true, email: admin.email };
  }

  // --------------------------------------------------------------------------
  // Bulk operations (per-item results; never bypasses verification policy)
  // --------------------------------------------------------------------------

  public async bulk(user: AuthUser, dto: BulkTenantDto): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    const ids = [
      ...new Set((dto.ids ?? []).map((i) => Number(i)).filter((i) => Number.isFinite(i))),
    ];
    const action = dto.action;
    if (ids.length === 0) throw new BadRequestException('No tenants selected.');
    if (!action) throw new BadRequestException('No bulk action specified.');

    const results: Array<{ id: number; ok: boolean; message: string }> = [];
    for (const id of ids) {
      try {
        if (action === 'verify') {
          await this.verify(user, id, { decision: 'VERIFY', note: dto.note });
        } else {
          await this.setLifecycle(user, id, action as LifecycleAction, dto.note);
        }
        results.push({ id, ok: true, message: 'Done' });
      } catch (err) {
        results.push({ id, ok: false, message: err instanceof Error ? err.message : 'Failed' });
      }
    }
    const succeeded = results.filter((r) => r.ok).length;
    this.logger.info({ action, total: ids.length, succeeded }, 'Bulk tenant operation finished');
    return { summary: { total: ids.length, succeeded, failed: ids.length - succeeded }, results };
  }
}
