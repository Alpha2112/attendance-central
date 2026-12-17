/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Injectable,
  Inject,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import crypto from 'node:crypto';
import { DatabaseClient, runInTransaction, bindToConnection } from '@attendance/database';
import { AuditService } from '../audit/audit.service.js';
import { MailerService } from '../mailer/mailer.service.js';
import { type AuthUser } from '../auth/auth.types.js';
import { toTenantContext } from '../auth/decorators.js';
import { resolveWriteTenantId } from '../auth/tenant-scope.js';
import {
  assertTenantCanSelfServe,
  selfServiceActivationSql,
} from '../payments/tenant-activation.js';
import { tenantAdminRoleMatch } from '../roles/tenant-admin-role.js';

const CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars

export interface GenerateCodeDto {
  tenantId?: number;
  planId?: number;
  billingCycle?: 'MONTHLY' | 'ANNUAL';
  note?: string;
  expiresDays?: number;
}

@Injectable()
export class ActivationCodesService {
  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}

  private assertPlatform(user: AuthUser): void {
    if (user.scope !== 'PLATFORM') {
      throw new ForbiddenException('Only a platform administrator can manage activation codes.');
    }
  }

  private newCode(): { code: string; hash: string; prefix: string } {
    const bytes = crypto.randomBytes(12);
    const raw = Array.from(bytes)
      .map((b) => CHARSET[b % CHARSET.length])
      .join('');
    const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
    return { code, hash: this.hash(code), prefix: raw.slice(0, 4) };
  }
  private hash(code: string): string {
    return crypto.createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
  }

  /** Records a FAILED redemption attempt. Never logs the code value itself. */
  private auditFailed(
    user: AuthUser,
    reason: string,
    prefix: string | null,
    tenantId: number | null = user.tenantId ?? null,
  ): void {
    this.audit.record({
      tenantId,
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      action: 'ACTIVATION_CODE_FAILED',
      module: 'Billing',
      description: `Activation code redemption failed (${reason})${prefix ? ` — ${prefix}-…` : ''}.`,
      resourceType: 'tenant',
      resourceId: String(tenantId ?? ''),
      status: 'FAILED',
    });
  }

  /** Super-admin generates a per-tenant activation code and emails it to the admin. */
  public async generate(user: AuthUser, dto: GenerateCodeDto): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    if (!dto.tenantId) throw new BadRequestException('A tenantId is required.');
    const tRows = (await this.db.query('SELECT name FROM tenants WHERE id = ? LIMIT 1', [
      dto.tenantId,
    ])) as any[];
    const tenant = tRows[0];
    if (!tenant) throw new NotFoundException(`Tenant ${dto.tenantId} not found`);

    const { code, hash, prefix } = this.newCode();
    const expiresDays = Math.min(Math.max(dto.expiresDays ?? 30, 1), 365);
    const expiresAt = new Date(Date.now() + expiresDays * 86400000);

    await this.db.query(
      `INSERT INTO activation_codes (code_hash, code_prefix, tenant_id, plan_id, billing_cycle, note, created_by, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        hash,
        prefix,
        dto.tenantId,
        dto.planId ?? null,
        dto.billingCycle ?? null,
        dto.note ?? null,
        user.id,
        expiresAt,
      ],
    );

    // Email the tenant's administrator the code.
    const adminRows = (await this.db.query(
      `SELECT u.email, u.full_name FROM users u
         JOIN organizations o ON o.id = u.organization_id
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id
       WHERE o.tenant_id = ? AND ${tenantAdminRoleMatch('r')}
       ORDER BY u.created_at ASC LIMIT 1`,
      [dto.tenantId],
    )) as any[];
    const admin = adminRows[0];
    let emailed = false;
    if (admin) {
      const link = this.mailer.url('/activate');
      const subject = `Your ${tenant.name} activation code`;
      const text = `Hi ${admin.full_name},\n\nUse this activation code to activate your Techive workspace:\n\n    ${code}\n\nEnter it at ${link}. It expires in ${expiresDays} days.`;
      await this.mailer.send({
        to: admin.email,
        subject,
        text,
        html: `<p>Hi ${admin.full_name},</p><p>Your activation code for <b>${tenant.name}</b>:</p><p style="font-size:20px;font-weight:700;letter-spacing:2px">${code}</p><p>Enter it at <a href="${link}">${link}</a>. Expires in ${expiresDays} days.</p>`,
      });
      emailed = true;
    }

    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      action: 'ACTIVATION_CODE_GENERATED',
      module: 'Platform Administration',
      description: `Generated activation code ${prefix}-… for tenant "${tenant.name}"${dto.planId ? ' (grants a plan)' : ''}.`,
      resourceType: 'tenant',
      resourceId: String(dto.tenantId),
      status: 'SUCCESS',
    });

    // The plaintext code is returned once so the admin can relay it too.
    return { code, prefix, expiresAt, emailed, emailedTo: admin?.email ?? null };
  }

  /** The tenant admin redeems a code for THEIR tenant → activates it (+ plan). */
  public async redeem(user: AuthUser, code: string): Promise<Record<string, unknown>> {
    // The ACTIVE workspace (a platform admin on a tenant host redeems for it).
    const tenantId = resolveWriteTenantId(toTenantContext(user), user.tenantId);
    if (tenantId == null)
      throw new BadRequestException('No tenant is associated with your account.');
    const hash = this.hash(code || '');
    if (!code) throw new BadRequestException('Enter an activation code.');

    const rows = (await this.db.query(
      `SELECT * FROM activation_codes WHERE code_hash = ? AND status = 'ACTIVE' LIMIT 1`,
      [hash],
    )) as any[];
    const ac = rows[0];
    if (!ac) {
      this.auditFailed(user, 'invalid or already used', null, tenantId);
      throw new BadRequestException('This activation code is invalid, used, or expired.');
    }
    if (ac.expires_at && new Date(ac.expires_at).getTime() < Date.now()) {
      await this.db.query("UPDATE activation_codes SET status = 'EXPIRED' WHERE id = ?", [ac.id]);
      this.auditFailed(user, 'expired', ac.code_prefix, tenantId);
      throw new BadRequestException('This activation code has expired.');
    }
    if (Number(ac.tenant_id) !== tenantId) {
      this.auditFailed(user, 'not valid for this tenant', ac.code_prefix, tenantId);
      throw new BadRequestException('This activation code is not valid for your account.');
    }

    // Consume the code, verify the workspace and apply the plan ATOMICALLY: a
    // failure midway must not burn the code without granting what it promised.
    // A suspended/archived workspace is refused and the code stays unused.
    let planCode: string | null = null;
    const consumed = await runInTransaction(this.db, async (conn) => {
      const tx = bindToConnection(conn);
      await assertTenantCanSelfServe(tx, tenantId, true);
      const upd = (await tx.query(
        "UPDATE activation_codes SET status = 'REDEEMED', redeemed_at = NOW(6), redeemed_by_user_id = ? WHERE id = ? AND status = 'ACTIVE'",
        [user.id, ac.id],
      )) as any;
      if (!upd?.affectedRows) return false; // race: someone else just used it

      await tx.query(selfServiceActivationSql('CODE'), [tenantId]);

      if (ac.plan_id) {
        const planRows = (await tx.query('SELECT code FROM plans WHERE id = ? LIMIT 1', [
          ac.plan_id,
        ])) as any[];
        planCode = planRows[0]?.code ?? null;
        const cycle = ac.billing_cycle === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';
        const now = new Date();
        const end = new Date(now);
        end.setMonth(end.getMonth() + (cycle === 'ANNUAL' ? 12 : 1));
        await tx.query(
          `INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, current_period_start, current_period_end)
           VALUES (?, ?, 'ACTIVE', ?, ?, ?)
           ON DUPLICATE KEY UPDATE plan_id = VALUES(plan_id), status = 'ACTIVE', billing_cycle = VALUES(billing_cycle),
             current_period_start = VALUES(current_period_start), current_period_end = VALUES(current_period_end),
             grace_until = NULL, canceled_at = NULL`,
          [tenantId, ac.plan_id, cycle, now, end],
        );
      }
      return true;
    });
    if (!consumed) {
      this.auditFailed(user, 'already used', ac.code_prefix, tenantId);
      throw new BadRequestException('This activation code was just used.');
    }

    this.audit.record({
      tenantId,
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      action: 'ACTIVATION_CODE_REDEEMED',
      module: 'Billing',
      description: `Redeemed activation code ${ac.code_prefix}-…${planCode ? ` (plan ${planCode})` : ''}; workspace verified.`,
      resourceType: 'tenant',
      resourceId: String(tenantId),
      status: 'SUCCESS',
    });

    return { ok: true, message: 'Your workspace is activated.', planCode };
  }

  /**
   * The caller's OWN tenant activation history (masked). Scoped to the active
   * tenant (a tenant user sees their own; a platform admin on a workspace host
   * sees that workspace's), never another tenant's. Only the code PREFIX is
   * returned — never the hash or the full code.
   */
  public async listMine(user: AuthUser): Promise<any[]> {
    const tenantId = resolveWriteTenantId(toTenantContext(user), user.tenantId);
    if (tenantId == null) return [];
    return (await this.db.query(
      `SELECT ac.id, ac.code_prefix, ac.status, ac.billing_cycle, ac.note,
              ac.created_at, ac.expires_at, ac.redeemed_at,
              p.code AS plan_code, u.full_name AS redeemed_by
       FROM activation_codes ac
       LEFT JOIN plans p ON p.id = ac.plan_id
       LEFT JOIN users u ON u.id = ac.redeemed_by_user_id
       WHERE ac.tenant_id = ?
       ORDER BY ac.created_at DESC`,
      [tenantId],
    )) as any[];
  }

  public async list(user: AuthUser, tenantId: number): Promise<any[]> {
    this.assertPlatform(user);
    return (await this.db.query(
      `SELECT ac.id, ac.code_prefix, ac.status, ac.note, ac.created_at, ac.expires_at, ac.redeemed_at,
              p.code AS plan_code
       FROM activation_codes ac LEFT JOIN plans p ON p.id = ac.plan_id
       WHERE ac.tenant_id = ? ORDER BY ac.created_at DESC`,
      [tenantId],
    )) as any[];
  }

  public async revoke(user: AuthUser, id: number): Promise<{ ok: true }> {
    this.assertPlatform(user);
    await this.db.query(
      "UPDATE activation_codes SET status = 'REVOKED' WHERE id = ? AND status = 'ACTIVE'",
      [id],
    );
    return { ok: true };
  }
}
