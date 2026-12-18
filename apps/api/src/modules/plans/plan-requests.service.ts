/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Injectable,
  Inject,
  ForbiddenException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseClient, runInTransaction } from '@attendance/database';
import { isSubscriptionUsable } from '@attendance/contracts';
import { AuditService } from '../audit/audit.service.js';
import { MailerService } from '../mailer/mailer.service.js';
import { type AuthUser } from '../auth/auth.types.js';
import { toTenantContext } from '../auth/decorators.js';
import { resolveWriteTenantId } from '../auth/tenant-scope.js';
import { tenantAdminRoleMatch } from '../roles/tenant-admin-role.js';

export interface CreateRequestDto {
  planId?: number;
  billingCycle?: 'MONTHLY' | 'ANNUAL';
  reason?: string;
}

export interface ListFilters {
  status?: string;
  search?: string;
  sort?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

/**
 * Status lifecycle:
 *   PENDING → UNDER_REVIEW | MORE_INFO | APPROVED | REJECTED | WITHDRAWN
 *   UNDER_REVIEW → MORE_INFO | APPROVED | REJECTED | WITHDRAWN
 *   MORE_INFO (Additional Information Required) → INFO_SUBMITTED | WITHDRAWN
 *   INFO_SUBMITTED (Information Submitted) → UNDER_REVIEW | MORE_INFO | APPROVED | REJECTED | WITHDRAWN
 *   APPROVED | REJECTED | WITHDRAWN = terminal
 */
/** Non-terminal statuses a platform admin can make a decision on. */
const ADMIN_OPEN = ['PENDING', 'UNDER_REVIEW', 'MORE_INFO', 'INFO_SUBMITTED'];
/** Non-terminal statuses a tenant can withdraw from. */
const TENANT_OPEN = ['PENDING', 'UNDER_REVIEW', 'MORE_INFO', 'INFO_SUBMITTED'];
/** Inline SQL list of the admin-actionable statuses (constants only — safe). */
const ADMIN_OPEN_SQL = ADMIN_OPEN.map((s) => `'${s}'`).join(',');

/**
 * Tenant plan-change request & platform-admin approval workflow.
 *
 * A request NEVER changes the active plan on its own — only a platform admin's
 * approval does, transactionally. Tenant-facing methods are confined to the
 * caller's active tenant; platform methods require subscriptions.manage.
 */
@Injectable()
export class PlanRequestsService {
  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}

  private assertManage(user: AuthUser): void {
    if (user.scope !== 'PLATFORM') {
      throw new ForbiddenException('Only a platform administrator can review plan requests.');
    }
  }

  private addMonths(from: Date, months: number): Date {
    const d = new Date(from);
    d.setMonth(d.getMonth() + months);
    return d;
  }

  // ---------------------------------------------------------------- tenant side

  /** A tenant admin submits a plan-change request (does NOT change the plan). */
  public async create(user: AuthUser, dto: CreateRequestDto): Promise<Record<string, unknown>> {
    const tenantId = resolveWriteTenantId(toTenantContext(user), user.tenantId);
    if (tenantId == null)
      throw new BadRequestException('No tenant is associated with your account.');
    if (!dto.planId) throw new BadRequestException('Choose a plan to request.');

    const planRows = (await this.db.query(
      // Only public, active plans can be requested — hidden/archived plans are
      // assigned by the platform directly (subscriptions.manage).
      'SELECT id, code, price_monthly FROM plans WHERE id = ? AND status = ? AND is_public = 1 LIMIT 1',
      [dto.planId, 'ACTIVE'],
    )) as any[];
    const plan = planRows[0];
    if (!plan) throw new NotFoundException('That plan is not available.');

    // Snapshot the current subscription/plan — used for billing-mode validation
    // and to classify the request.
    const curRows = (await this.db.query(
      `SELECT s.plan_id, s.status AS sub_status, s.current_period_end, s.grace_until,
              p.code AS plan_code, p.price_monthly
         FROM subscriptions s LEFT JOIN plans p ON p.id = s.plan_id
         WHERE s.tenant_id = ? LIMIT 1`,
      [tenantId],
    )) as any[];
    const cur = curRows[0];
    const curPlanId = cur?.plan_id ?? null;

    // Billing-mode rule: you cannot request the plan you are already on while it
    // is usable. An EXPIRED plan (period + grace over — the same rule the
    // entitlement checks use) can be requested again: that is a renewal.
    const usable =
      cur && ['ACTIVE', 'TRIAL'].includes(String(cur.sub_status)) && isSubscriptionUsable(cur);
    const samePlan = curPlanId != null && Number(curPlanId) === Number(dto.planId);
    if (usable && samePlan) {
      throw new BadRequestException(
        `You are already on the ${cur.plan_code ?? plan.code} plan — no request is needed.`,
      );
    }

    // One open request per tenant — no conflicting in-flight requests.
    const openRows = (await this.db.query(
      `SELECT id FROM plan_requests WHERE tenant_id = ? AND status IN (?, ?, ?, ?) LIMIT 1`,
      [tenantId, ...ADMIN_OPEN],
    )) as any[];
    if (openRows[0]) {
      throw new BadRequestException(
        'You already have an in-progress plan request. Withdraw it before submitting another.',
      );
    }

    const kind = !curPlanId
      ? 'NEW'
      : samePlan
        ? 'RENEWAL'
        : Number(plan.price_monthly) > Number(cur.price_monthly)
          ? 'UPGRADE'
          : Number(plan.price_monthly) < Number(cur.price_monthly)
            ? 'DOWNGRADE'
            : 'CHANGE';

    const cycle = dto.billingCycle === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';
    const reason = (dto.reason ?? '').trim().slice(0, 1000) || null;

    const res = (await this.db.query(
      `INSERT INTO plan_requests
         (tenant_id, requested_plan_id, current_plan_id, billing_cycle, kind, status, reason, requested_by)
       VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
      [tenantId, dto.planId, curPlanId, cycle, kind, reason, user.id],
    )) as any;

    this.audit.record({
      tenantId,
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      action: 'PLAN_REQUEST_SUBMITTED',
      module: 'Billing',
      description: `Requested plan "${plan.code}" (${kind}, ${cycle}).`,
      resourceType: 'plan_request',
      resourceId: String(res.insertId),
      status: 'SUCCESS',
    });

    return { id: res.insertId, status: 'PENDING', kind };
  }

  /** The caller tenant's own request history. */
  public async listMine(user: AuthUser): Promise<any[]> {
    const tenantId = resolveWriteTenantId(toTenantContext(user), user.tenantId);
    if (tenantId == null) return [];
    return (await this.db.query(
      `SELECT pr.id, pr.status, pr.kind, pr.billing_cycle, pr.reason, pr.decision_comment,
              pr.info_response, pr.info_responded_at, pr.created_at, pr.decided_at,
              rp.code AS requested_plan, cp.code AS current_plan,
              du.full_name AS decided_by_name
       FROM plan_requests pr
         LEFT JOIN plans rp ON rp.id = pr.requested_plan_id
         LEFT JOIN plans cp ON cp.id = pr.current_plan_id
         LEFT JOIN users du ON du.id = pr.decided_by
       WHERE pr.tenant_id = ?
       ORDER BY pr.created_at DESC`,
      [tenantId],
    )) as any[];
  }

  /** A tenant withdraws its own still-open request (any non-terminal state). */
  public async withdraw(user: AuthUser, id: number): Promise<{ ok: true }> {
    const tenantId = resolveWriteTenantId(toTenantContext(user), user.tenantId);
    if (tenantId == null) throw new NotFoundException('Request not found.');
    const res = (await this.db.query(
      `UPDATE plan_requests SET status = 'WITHDRAWN'
       WHERE id = ? AND tenant_id = ? AND status IN (?, ?, ?, ?)`,
      [id, tenantId, ...TENANT_OPEN],
    )) as any;
    if (!res?.affectedRows) {
      throw new BadRequestException('This request cannot be withdrawn.');
    }
    this.audit.record({
      tenantId,
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      action: 'PLAN_REQUEST_WITHDRAWN',
      module: 'Billing',
      description: `Withdrew plan request #${id}.`,
      resourceType: 'plan_request',
      resourceId: String(id),
      status: 'SUCCESS',
    });
    return { ok: true };
  }

  /**
   * A tenant answers an admin's "additional information required" request: stores
   * the response and moves MORE_INFO → INFO_SUBMITTED so the admin can review again.
   */
  public async respondInfo(
    user: AuthUser,
    id: number,
    message: string,
  ): Promise<{ ok: true; status: 'INFO_SUBMITTED' }> {
    const tenantId = resolveWriteTenantId(toTenantContext(user), user.tenantId);
    if (tenantId == null) throw new NotFoundException('Request not found.');
    const text = (message ?? '').trim().slice(0, 1000);
    if (!text) throw new BadRequestException('Enter the requested information.');
    const res = (await this.db.query(
      `UPDATE plan_requests
         SET status = 'INFO_SUBMITTED', info_response = ?, info_responded_at = NOW(6)
       WHERE id = ? AND tenant_id = ? AND status = 'MORE_INFO'`,
      [text, id, tenantId],
    )) as any;
    if (!res?.affectedRows) {
      throw new BadRequestException('This request is not awaiting your information.');
    }
    this.audit.record({
      tenantId,
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      action: 'PLAN_REQUEST_INFO_SUBMITTED',
      module: 'Billing',
      description: `Submitted additional information for plan request #${id}.`,
      resourceType: 'plan_request',
      resourceId: String(id),
      status: 'SUCCESS',
    });
    return { ok: true, status: 'INFO_SUBMITTED' };
  }

  // -------------------------------------------------------------- platform side

  /** Platform: all requests across tenants, filterable/sortable/paginated. */
  public async listAll(user: AuthUser, f: ListFilters): Promise<{ items: any[]; total: number }> {
    this.assertManage(user);
    const where: string[] = ['1=1'];
    const params: unknown[] = [];
    if (f.status) {
      where.push('pr.status = ?');
      params.push(f.status.toUpperCase());
    }
    if (f.search) {
      where.push('(t.name LIKE ? OR t.code LIKE ? OR t.subdomain LIKE ?)');
      const like = `%${f.search.trim()}%`;
      params.push(like, like, like);
    }
    const whereSql = where.join(' AND ');
    const order = f.sort === 'asc' ? 'ASC' : 'DESC';
    const limit = Math.min(Math.max(Number(f.limit) || 25, 1), 100);
    const offset = Math.max(Number(f.offset) || 0, 0);

    const countRows = (await this.db.query(
      `SELECT COUNT(*) AS n FROM plan_requests pr JOIN tenants t ON t.id = pr.tenant_id WHERE ${whereSql}`,
      params,
    )) as Array<{ n: number }>;
    const total = Number(countRows[0]?.n ?? 0);

    const items = (await this.db.query(
      `SELECT pr.id, pr.status, pr.kind, pr.billing_cycle, pr.reason, pr.decision_comment,
              pr.info_response, pr.info_responded_at, pr.created_at, pr.decided_at, pr.tenant_id,
              t.name AS tenant_name, t.subdomain AS tenant_subdomain,
              rp.code AS requested_plan, cp.code AS current_plan,
              ru.full_name AS requested_by_name, du.full_name AS decided_by_name
       FROM plan_requests pr
         JOIN tenants t ON t.id = pr.tenant_id
         LEFT JOIN plans rp ON rp.id = pr.requested_plan_id
         LEFT JOIN plans cp ON cp.id = pr.current_plan_id
         LEFT JOIN users ru ON ru.id = pr.requested_by
         LEFT JOIN users du ON du.id = pr.decided_by
       WHERE ${whereSql}
       ORDER BY pr.created_at ${order}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    )) as any[];
    return { items, total };
  }

  private async loadForDecision(id: number): Promise<any> {
    const rows = (await this.db.query(
      `SELECT pr.*, rp.code AS requested_plan FROM plan_requests pr
         LEFT JOIN plans rp ON rp.id = pr.requested_plan_id WHERE pr.id = ? LIMIT 1`,
      [id],
    )) as any[];
    if (!rows[0]) throw new NotFoundException(`Plan request ${id} not found`);
    return rows[0];
  }

  /** Approve: transactionally decide + apply the plan to the tenant's subscription. */
  public async approve(
    user: AuthUser,
    id: number,
    comment?: string,
  ): Promise<Record<string, unknown>> {
    this.assertManage(user);
    const req = await this.loadForDecision(id);
    if (!ADMIN_OPEN.includes(req.status)) {
      throw new BadRequestException('This request has already been decided.');
    }
    const cycle = req.billing_cycle === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';
    const note = (comment ?? '').trim().slice(0, 1000) || null;

    await runInTransaction(this.db, async (cx) => {
      // Guarded transition prevents double-approval / races.
      const [upd] = (await cx.query(
        `UPDATE plan_requests SET status = 'APPROVED', decided_by = ?, decided_at = NOW(6), decision_comment = ?
         WHERE id = ? AND status IN (${ADMIN_OPEN_SQL})`,
        [user.id, note, id],
      )) as any;
      if (!upd?.affectedRows)
        throw new BadRequestException('This request has already been decided.');

      const now = new Date();
      const end = this.addMonths(now, cycle === 'ANNUAL' ? 12 : 1);
      await cx.query(
        `INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, current_period_start, current_period_end)
         VALUES (?, ?, 'ACTIVE', ?, ?, ?)
         ON DUPLICATE KEY UPDATE plan_id = VALUES(plan_id), status = 'ACTIVE', billing_cycle = VALUES(billing_cycle),
           current_period_start = VALUES(current_period_start), current_period_end = VALUES(current_period_end),
           grace_until = NULL, canceled_at = NULL`,
        [req.tenant_id, req.requested_plan_id, cycle, now, end],
      );
    });

    this.audit.record({
      tenantId: Number(req.tenant_id),
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      action: 'PLAN_REQUEST_APPROVED',
      module: 'Platform Administration',
      description: `Approved plan request #${id} → "${req.requested_plan}" for tenant ${req.tenant_id}.`,
      resourceType: 'plan_request',
      resourceId: String(id),
      status: 'SUCCESS',
    });
    void this.notifyTenant(Number(req.tenant_id), 'approved', req.requested_plan, note);
    return { ok: true, status: 'APPROVED' };
  }

  /** Reject: records the reason; NEVER changes the active plan. */
  public async reject(
    user: AuthUser,
    id: number,
    comment?: string,
  ): Promise<Record<string, unknown>> {
    return this.decideNoChange(user, id, 'REJECTED', 'PLAN_REQUEST_REJECTED', comment, true);
  }

  /** Ask the tenant for more information (keeps the request open). */
  public async requestInfo(
    user: AuthUser,
    id: number,
    comment?: string,
  ): Promise<Record<string, unknown>> {
    return this.decideNoChange(user, id, 'MORE_INFO', 'PLAN_REQUEST_MORE_INFO', comment, true);
  }

  /** Admin marks a request as under review (PENDING / INFO_SUBMITTED → UNDER_REVIEW). */
  public async startReview(
    user: AuthUser,
    id: number,
  ): Promise<{ ok: true; status: 'UNDER_REVIEW' }> {
    this.assertManage(user);
    const res = (await this.db.query(
      `UPDATE plan_requests SET status = 'UNDER_REVIEW'
       WHERE id = ? AND status IN ('PENDING','INFO_SUBMITTED')`,
      [id],
    )) as any;
    if (!res?.affectedRows) {
      throw new BadRequestException('This request cannot be moved to review.');
    }
    const req = await this.loadForDecision(id);
    this.audit.record({
      tenantId: Number(req.tenant_id),
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      action: 'PLAN_REQUEST_UNDER_REVIEW',
      module: 'Platform Administration',
      description: `Started review of plan request #${id}.`,
      resourceType: 'plan_request',
      resourceId: String(id),
      status: 'SUCCESS',
    });
    return { ok: true, status: 'UNDER_REVIEW' };
  }

  private async decideNoChange(
    user: AuthUser,
    id: number,
    newStatus: 'REJECTED' | 'MORE_INFO',
    action: string,
    comment: string | undefined,
    commentRequired: boolean,
  ): Promise<Record<string, unknown>> {
    this.assertManage(user);
    const note = (comment ?? '').trim().slice(0, 1000);
    if (commentRequired && !note) {
      throw new BadRequestException('A comment is required for this action.');
    }
    const req = await this.loadForDecision(id);
    if (!ADMIN_OPEN.includes(req.status)) {
      throw new BadRequestException('This request has already been decided.');
    }
    const res = (await this.db.query(
      `UPDATE plan_requests SET status = ?, decided_by = ?, decided_at = NOW(6), decision_comment = ?
       WHERE id = ? AND status IN (${ADMIN_OPEN_SQL})`,
      [newStatus, user.id, note || null, id],
    )) as any;
    if (!res?.affectedRows) throw new BadRequestException('This request has already been decided.');

    this.audit.record({
      tenantId: Number(req.tenant_id),
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      action,
      module: 'Platform Administration',
      description: `${newStatus === 'REJECTED' ? 'Rejected' : 'Requested more info on'} plan request #${id}.`,
      resourceType: 'plan_request',
      resourceId: String(id),
      status: 'SUCCESS',
    });
    void this.notifyTenant(
      Number(req.tenant_id),
      newStatus === 'REJECTED' ? 'rejected' : 'needs more information',
      req.requested_plan,
      note,
    );
    return { ok: true, status: newStatus };
  }

  /** Best-effort email to the tenant's admin on a decision. Never throws. */
  private async notifyTenant(
    tenantId: number,
    outcome: string,
    planCode: string | null,
    comment: string | null,
  ): Promise<void> {
    try {
      const adminRows = (await this.db.query(
        `SELECT u.email, u.full_name FROM users u
           JOIN organizations o ON o.id = u.organization_id
           JOIN user_roles ur ON ur.user_id = u.id
           JOIN roles r ON r.id = ur.role_id
         WHERE o.tenant_id = ? AND ${tenantAdminRoleMatch('r')}
         ORDER BY u.created_at ASC LIMIT 1`,
        [tenantId],
      )) as any[];
      const admin = adminRows[0];
      if (!admin) return;
      const link = this.mailer.url('/billing');
      const subject = `Your plan request was ${outcome}`;
      const body = `Hi ${admin.full_name},\n\nYour request${planCode ? ` for the "${planCode}" plan` : ''} was ${outcome}.${comment ? `\n\nNote from the administrator: ${comment}` : ''}\n\nView details at ${link}.`;
      await this.mailer.send({
        to: admin.email,
        subject,
        text: body,
        html: `<p>Hi ${admin.full_name},</p><p>Your request${planCode ? ` for the <b>${planCode}</b> plan` : ''} was <b>${outcome}</b>.</p>${comment ? `<p>Note from the administrator: ${comment}</p>` : ''}<p>View details at <a href="${link}">${link}</a>.</p>`,
      });
    } catch {
      /* notifications are best-effort */
    }
  }
}
