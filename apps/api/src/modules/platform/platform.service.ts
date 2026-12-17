/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Injectable,
  Inject,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';
import type { AppLogger } from '@attendance/logging';
import { LOGGER_TOKEN } from '../logging/logging.module.js';
import { AuditService } from '../audit/audit.service.js';
import { type AuthUser } from '../auth/auth.types.js';
import { type AnalyticsQuery } from './dto/platform.dto.js';

/**
 * Super-Admin Platform service (SaaS Phase 6) — global, cross-tenant oversight.
 *
 * Every method requires PLATFORM scope. Analytics time-series are computed from
 * the source tables and persisted into `platform_metrics_daily` (a rollup that a
 * future scheduled job can refresh), while point-in-time snapshots are computed
 * live. Settings and impersonation changes are audited.
 */
@Injectable()
export class PlatformService {
  /** Known platform settings and the shape each value must take. */
  private static readonly SETTING_KEYS: Record<string, 'boolean' | 'number' | 'string'> = {
    public_registration_enabled: 'boolean',
    default_trial_days: 'number',
    maintenance_banner_enabled: 'boolean',
    maintenance_message: 'string',
  };

  private static readonly IMPERSONATION_TTL_MINUTES = 30;

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(LOGGER_TOKEN) private readonly logger: AppLogger,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private assertPlatform(user: AuthUser): void {
    if (user.scope !== 'PLATFORM') {
      throw new ForbiddenException('Only a platform administrator can access this resource.');
    }
  }

  private recordAudit(
    user: AuthUser,
    action: string,
    description: string,
    resourceType = 'platform',
    resourceId: string | number = '-',
    extra?: { before?: unknown; after?: unknown },
  ): void {
    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      actorRole: user.roles?.[0] ?? null,
      action,
      module: 'Platform Administration',
      description,
      resourceType,
      resourceId: String(resourceId),
      beforeState: extra?.before ?? null,
      afterState: extra?.after ?? null,
      status: 'SUCCESS',
    });
  }

  private n(v: unknown): number {
    return Number(v ?? 0);
  }

  // --------------------------------------------------------------------------
  // Analytics & revenue
  // --------------------------------------------------------------------------

  public async analytics(user: AuthUser, q: AnalyticsQuery): Promise<Record<string, unknown>> {
    this.assertPlatform(user);

    // Resolve an inclusive [from, to] day window (default: last 90 days).
    const toDay = (q.to && /^\d{4}-\d{2}-\d{2}/.test(q.to) ? q.to : new Date().toISOString()).slice(
      0,
      10,
    );
    const fromDay =
      q.from && /^\d{4}-\d{2}-\d{2}/.test(q.from)
        ? q.from.slice(0, 10)
        : new Date(new Date(toDay).getTime() - 89 * 86_400_000).toISOString().slice(0, 10);
    const fromTs = `${fromDay} 00:00:00`;
    const toTs = `${toDay} 23:59:59`;

    // --- Daily series straight from source tables ---------------------------
    const [signupRows, revenueRows, newSubRows, churnRows] = await Promise.all([
      this.db.query(
        `SELECT DATE(created_at) d, COUNT(*) n FROM tenants
          WHERE created_at BETWEEN ? AND ? GROUP BY DATE(created_at)`,
        [fromTs, toTs],
      ) as Promise<any[]>,
      this.db.query(
        `SELECT DATE(created_at) d, COALESCE(SUM(amount),0) rev, COUNT(*) cnt FROM payments
          WHERE status = 'SUCCESS' AND created_at BETWEEN ? AND ? GROUP BY DATE(created_at)`,
        [fromTs, toTs],
      ) as Promise<any[]>,
      this.db.query(
        `SELECT DATE(created_at) d, COUNT(*) n FROM subscriptions
          WHERE created_at BETWEEN ? AND ? GROUP BY DATE(created_at)`,
        [fromTs, toTs],
      ) as Promise<any[]>,
      this.db.query(
        `SELECT DATE(canceled_at) d, COUNT(*) n FROM subscriptions
          WHERE canceled_at IS NOT NULL AND canceled_at BETWEEN ? AND ? GROUP BY DATE(canceled_at)`,
        [fromTs, toTs],
      ) as Promise<any[]>,
    ]);

    const key = (v: unknown) => new Date(v as string).toISOString().slice(0, 10);
    const signupBy = new Map(signupRows.map((r) => [key(r.d), this.n(r.n)]));
    const revBy = new Map(revenueRows.map((r) => [key(r.d), this.n(r.rev)]));
    const payCntBy = new Map(revenueRows.map((r) => [key(r.d), this.n(r.cnt)]));
    const newSubBy = new Map(newSubRows.map((r) => [key(r.d), this.n(r.n)]));
    const churnBy = new Map(churnRows.map((r) => [key(r.d), this.n(r.n)]));

    const series: Array<Record<string, number | string>> = [];
    for (
      let t = new Date(`${fromDay}T00:00:00Z`);
      key(t) <= toDay;
      t = new Date(t.getTime() + 86_400_000)
    ) {
      const d = key(t);
      series.push({
        date: d,
        signups: signupBy.get(d) ?? 0,
        revenue: revBy.get(d) ?? 0,
        payments: payCntBy.get(d) ?? 0,
        newSubscriptions: newSubBy.get(d) ?? 0,
        churned: churnBy.get(d) ?? 0,
      });
    }

    // Persist the rollup (idempotent upsert) so a scheduled refresh can later
    // serve reads directly. Best-effort: analytics never fails on a rollup hiccup.
    await this.persistRollup(series).catch((err) =>
      this.logger?.warn?.(
        { error: err instanceof Error ? err.message : String(err) },
        'platform_metrics_daily rollup upsert failed (non-fatal)',
      ),
    );

    // --- Point-in-time snapshots (live) -------------------------------------
    const tenantRows = (await this.db.query(
      `SELECT COUNT(*) total,
              SUM(status = 'ACTIVE') active,
              SUM(status = 'PENDING') pending,
              SUM(status = 'SUSPENDED') suspended,
              SUM(status = 'ARCHIVED') archived
         FROM tenants`,
    )) as any[];
    const tStat = tenantRows[0] ?? {};

    const subStatusRows = (await this.db.query(
      `SELECT status, COUNT(*) n FROM subscriptions GROUP BY status`,
    )) as any[];
    const subscriptionsByStatus: Record<string, number> = {};
    for (const r of subStatusRows) subscriptionsByStatus[String(r.status)] = this.n(r.n);

    const planRows = (await this.db.query(
      `SELECT p.id, p.code, p.name, p.currency,
              COUNT(s.id) subs,
              COALESCE(SUM(CASE
                WHEN s.status = 'ACTIVE' AND s.billing_cycle = 'ANNUAL' THEN p.price_annual / 12
                WHEN s.status = 'ACTIVE' THEN p.price_monthly
                ELSE 0 END), 0) mrr
         FROM plans p
         LEFT JOIN subscriptions s
           ON s.plan_id = p.id AND s.status IN ('ACTIVE','TRIAL','PAST_DUE')
        GROUP BY p.id, p.code, p.name, p.currency
        ORDER BY p.sort_order ASC`,
    )) as any[];
    const planDistribution = planRows.map((r) => ({
      code: r.code,
      name: r.name,
      currency: r.currency,
      subscriptions: this.n(r.subs),
      mrr: this.n(r.mrr),
    }));
    const mrr = planDistribution.reduce((s, p) => s + p.mrr, 0);

    const payingRows = (await this.db.query(
      `SELECT COUNT(*) n FROM subscriptions WHERE status = 'ACTIVE'`,
    )) as any[];

    // Totals over the selected window.
    const windowTotals = { signups: 0, revenue: 0, newSubscriptions: 0, churned: 0 };
    for (const row of series) {
      windowTotals.signups += Number(row.signups);
      windowTotals.revenue += Number(row.revenue);
      windowTotals.newSubscriptions += Number(row.newSubscriptions);
      windowTotals.churned += Number(row.churned);
    }

    const currency =
      planDistribution.find((p) => p.mrr > 0)?.currency ?? planDistribution[0]?.currency ?? 'USD';

    return {
      range: { from: fromDay, to: toDay },
      currency,
      snapshot: {
        tenants: {
          total: this.n(tStat.total),
          active: this.n(tStat.active),
          pending: this.n(tStat.pending),
          suspended: this.n(tStat.suspended),
          archived: this.n(tStat.archived),
        },
        payingTenants: this.n(payingRows[0]?.n),
        mrr,
        arr: mrr * 12,
        subscriptionsByStatus,
        planDistribution,
      },
      windowTotals,
      series,
    };
  }

  /** Idempotently upserts one rollup row per day in the series. */
  private async persistRollup(series: Array<Record<string, number | string>>): Promise<void> {
    for (const row of series) {
      await this.db.query(
        `INSERT INTO platform_metrics_daily
           (metric_date, signups, new_subscriptions, churned_subscriptions, revenue, payments_count)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           signups = VALUES(signups),
           new_subscriptions = VALUES(new_subscriptions),
           churned_subscriptions = VALUES(churned_subscriptions),
           revenue = VALUES(revenue),
           payments_count = VALUES(payments_count)`,
        [row.date, row.signups, row.newSubscriptions, row.churned, row.revenue, row.payments],
      );
    }
  }

  // --------------------------------------------------------------------------
  // System / integration health
  // --------------------------------------------------------------------------

  public async health(user: AuthUser): Promise<Record<string, unknown>> {
    this.assertPlatform(user);

    const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        this.logger?.warn?.(
          { error: err instanceof Error ? err.message : String(err) },
          'platform health probe failed',
        );
        return fallback;
      }
    };

    // Database reachability.
    const database = await safe(
      async () => {
        await this.db.query('SELECT 1');
        return { ok: true };
      },
      { ok: false },
    );

    // Webhook delivery over the last 24h (success = HTTP 2xx).
    const webhooks = await safe(
      async () => {
        const rows = (await this.db.query(
          `SELECT COUNT(*) total,
                SUM(http_status_code >= 200 AND http_status_code < 300) ok,
                SUM(http_status_code IS NULL OR http_status_code < 200 OR http_status_code >= 300) failed
           FROM delivery_attempts
          WHERE created_at >= DATE_SUB(NOW(6), INTERVAL 24 HOUR)`,
        )) as any[];
        const r = rows[0] ?? {};
        const total = this.n(r.total);
        const ok = this.n(r.ok);
        return {
          windowHours: 24,
          total,
          delivered: ok,
          failed: this.n(r.failed),
          successRate: total > 0 ? Math.round((ok / total) * 1000) / 10 : null,
        };
      },
      { windowHours: 24, total: 0, delivered: 0, failed: 0, successRate: null },
    );

    // Outbox backlog by status (all-time pending / failed are what matter).
    const outbox = await safe(
      async () => {
        const rows = (await this.db.query(
          `SELECT status, COUNT(*) n FROM outbox_events GROUP BY status`,
        )) as any[];
        const byStatus: Record<string, number> = {};
        for (const r of rows) byStatus[String(r.status)] = this.n(r.n);
        return {
          byStatus,
          pending: byStatus['PENDING'] ?? 0,
          failed: byStatus['FAILED'] ?? 0,
        };
      },
      { byStatus: {}, pending: 0, failed: 0 },
    );

    // Sync jobs over the last 24h.
    const syncJobs = await safe(
      async () => {
        const rows = (await this.db.query(
          `SELECT status, COUNT(*) n FROM sync_jobs
          WHERE created_at >= DATE_SUB(NOW(6), INTERVAL 24 HOUR) GROUP BY status`,
        )) as any[];
        const byStatus: Record<string, number> = {};
        for (const r of rows) byStatus[String(r.status)] = this.n(r.n);
        return {
          windowHours: 24,
          byStatus,
          failed: byStatus['FAILED'] ?? 0,
        };
      },
      { windowHours: 24, byStatus: {}, failed: 0 },
    );

    const healthy =
      database.ok &&
      outbox.failed === 0 &&
      (webhooks.successRate == null || webhooks.successRate >= 90);

    return {
      status: healthy ? 'HEALTHY' : 'DEGRADED',
      checkedAt: new Date().toISOString(),
      database,
      webhooks,
      outbox,
      syncJobs,
    };
  }

  // --------------------------------------------------------------------------
  // Platform settings
  // --------------------------------------------------------------------------

  public async getSettings(user: AuthUser): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    const rows = (await this.db.query(
      `SELECT setting_key, value, description, updated_at FROM platform_settings ORDER BY setting_key ASC`,
    )) as any[];
    // Two-step sign-in has its own card + endpoint (step-up, server lock), so it
    // is never edited through this generic list.
    const items = rows
      .filter((r) => r.setting_key !== 'mfa_platform_admins_required')
      .map((r) => ({
      key: r.setting_key,
      value: this.parseJson(r.value),
      type: PlatformService.SETTING_KEYS[r.setting_key] ?? 'string',
      description: r.description,
      updatedAt: r.updated_at ? new Date(r.updated_at as string).toISOString() : null,
    }));
    return { items };
  }

  public async updateSettings(
    user: AuthUser,
    patch: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new BadRequestException('Provide a map of settings to update.');
    }
    const keys = Object.keys(patch);
    if (keys.length === 0) throw new BadRequestException('No settings provided.');

    for (const k of keys) {
      const expected = PlatformService.SETTING_KEYS[k];
      if (!expected) throw new BadRequestException(`Unknown setting "${k}".`);
      const v = patch[k];
      const coerced = this.coerce(k, v, expected);
      await this.db.query(
        `INSERT INTO platform_settings (setting_key, value, updated_by)
         VALUES (?, CAST(? AS JSON), ?)
         ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)`,
        [k, JSON.stringify(coerced), user.id],
      );
    }

    this.recordAudit(
      user,
      'PLATFORM_SETTINGS_UPDATED',
      `Updated platform settings: ${keys.join(', ')}.`,
      'platform_settings',
      keys.join(','),
      { after: patch },
    );
    return this.getSettings(user);
  }

  private coerce(key: string, v: unknown, type: 'boolean' | 'number' | 'string'): unknown {
    if (type === 'boolean') {
      if (typeof v === 'boolean') return v;
      if (v === 'true' || v === 1 || v === '1') return true;
      if (v === 'false' || v === 0 || v === '0') return false;
      throw new BadRequestException(`"${key}" must be a boolean.`);
    }
    if (type === 'number') {
      const num = Number(v);
      if (!Number.isFinite(num)) throw new BadRequestException(`"${key}" must be a number.`);
      return num;
    }
    return v == null ? '' : String(v);
  }

  private parseJson(v: unknown): unknown {
    if (v == null) return null;
    if (typeof v === 'string') {
      try {
        return JSON.parse(v);
      } catch {
        return v;
      }
    }
    return v;
  }

  // --------------------------------------------------------------------------
  // Platform audit explorer (cross-tenant)
  // --------------------------------------------------------------------------

  public async auditLog(user: AuthUser, q: Record<string, unknown>): Promise<unknown> {
    this.assertPlatform(user);
    // No tenant context → AuditService returns the full cross-tenant view.
    return this.audit.query({
      search: q.search as string | undefined,
      action: q.action as string | undefined,
      module: q.module as string | undefined,
      status: q.status as string | undefined,
      role: q.role as string | undefined,
      ip: q.ip as string | undefined,
      dateFrom: q.dateFrom as string | undefined,
      dateTo: q.dateTo as string | undefined,
      sort: q.sort === 'asc' ? 'asc' : 'desc',
      page: q.page ? Number(q.page) : undefined,
      pageSize: q.pageSize ? Number(q.pageSize) : undefined,
    });
  }

  public async auditFacets(user: AuthUser): Promise<unknown> {
    this.assertPlatform(user);
    return this.audit.facets();
  }

  // --------------------------------------------------------------------------
  // Support impersonation (read-only, audited, time-boxed)
  // --------------------------------------------------------------------------

  public async startImpersonation(
    user: AuthUser,
    tenantId: number,
    reason: string | undefined,
    ip?: string | null,
  ): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    const tRows = (await this.db.query('SELECT id, name FROM tenants WHERE id = ? LIMIT 1', [
      tenantId,
    ])) as any[];
    const tenant = tRows[0];
    if (!tenant) throw new NotFoundException(`Tenant ${tenantId} not found.`);

    // One active session per admin: close any existing one first.
    await this.db.query(
      `UPDATE impersonation_sessions SET status = 'ENDED', ended_at = NOW(6)
        WHERE admin_user_id = ? AND status = 'ACTIVE'`,
      [user.id],
    );

    const res = (await this.db.query(
      `INSERT INTO impersonation_sessions (admin_user_id, tenant_id, reason, expires_at, ip_address)
       VALUES (?, ?, ?, DATE_ADD(NOW(6), INTERVAL ? MINUTE), ?)`,
      [
        user.id,
        tenantId,
        reason?.slice(0, 500) ?? null,
        PlatformService.IMPERSONATION_TTL_MINUTES,
        ip ?? null,
      ],
    )) as any;
    const sessionId = Number(res?.insertId ?? 0);

    this.recordAudit(
      user,
      'IMPERSONATION_START',
      `Started read-only impersonation of tenant "${tenant.name}" (#${tenantId})${reason ? ` — ${reason}` : ''}.`,
      'tenant',
      tenantId,
    );

    return {
      ok: true,
      sessionId,
      tenantId,
      tenantName: tenant.name,
      ttlMinutes: PlatformService.IMPERSONATION_TTL_MINUTES,
    };
  }

  public async stopImpersonation(user: AuthUser): Promise<Record<string, unknown>> {
    const adminId = user.impersonation?.adminUserId ?? user.id;
    const activeRows = (await this.db.query(
      `SELECT id, tenant_id FROM impersonation_sessions
        WHERE admin_user_id = ? AND status = 'ACTIVE' ORDER BY id DESC LIMIT 1`,
      [adminId],
    )) as any[];
    const active = activeRows[0];
    await this.db.query(
      `UPDATE impersonation_sessions SET status = 'ENDED', ended_at = NOW(6)
        WHERE admin_user_id = ? AND status = 'ACTIVE'`,
      [adminId],
    );
    if (active) {
      this.recordAudit(
        user,
        'IMPERSONATION_STOP',
        `Ended impersonation of tenant #${active.tenant_id}.`,
        'tenant',
        active.tenant_id,
      );
    }
    return { ok: true, stopped: Boolean(active) };
  }

  public status(user: AuthUser): Record<string, unknown> {
    return { impersonation: user.impersonation ?? null };
  }
}
