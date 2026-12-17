/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Injectable,
  Inject,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementsService, type Entitlements } from '../entitlements/entitlements.service.js';
import { type AuthUser } from '../auth/auth.types.js';
import { toTenantContext } from '../auth/decorators.js';
import { resolveWriteTenantId } from '../auth/tenant-scope.js';

/** Why there is no recurring payment to count down to (when `recurring` is false). */
export type NoPaymentReason = 'NO_SUBSCRIPTION' | 'FREE_PLAN' | 'CANCELED';

/** The next expected payment for a tenant (authoritative, derived from the subscription). */
export interface NextPayment {
  /** True only for a paid, non-cancelled plan that will bill again. */
  recurring: boolean;
  /** ISO date the next payment (or, for a cancelled plan, access) falls due. */
  date: string | null;
  amount: number | null;
  currency: string | null;
  billingCycle: string | null;
  /** Present when `recurring` is false, explaining why. */
  reason: NoPaymentReason | null;
}

/**
 * Derives the next expected payment from resolved entitlements. Pure (no I/O) so
 * it is the single source of truth for both the billing page and the global
 * countdown, and is unit-testable in isolation.
 *
 * A payment is only expected for a paid plan (price > 0) that is active/trialing
 * and not cancelled. Free plans, cancelled subscriptions and grandfathered
 * tenants with no subscription have no recurring payment.
 */
export function computeNextPayment(e: Entitlements): NextPayment {
  const currency = e.currency ?? null;
  const billingCycle = e.billingCycle ?? null;
  if (!e.hasSubscription) {
    return {
      recurring: false,
      date: null,
      amount: null,
      currency,
      billingCycle,
      reason: 'NO_SUBSCRIPTION',
    };
  }
  // A cancelled plan keeps access until the period end but will NOT bill again.
  if (e.status === 'CANCELED') {
    return {
      recurring: false,
      date: e.currentPeriodEnd ?? null,
      amount: null,
      currency,
      billingCycle,
      reason: 'CANCELED',
    };
  }
  const cycle = billingCycle === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';
  const amount = cycle === 'ANNUAL' ? e.priceAnnual : e.priceMonthly;
  if (amount == null || amount <= 0) {
    return {
      recurring: false,
      date: null,
      amount: amount ?? null,
      currency,
      billingCycle: cycle,
      reason: 'FREE_PLAN',
    };
  }
  // Paid, recurring: the next payment is due at the current period end.
  return {
    recurring: true,
    date: e.currentPeriodEnd ?? null,
    amount,
    currency: currency ?? 'USD',
    billingCycle: cycle,
    reason: null,
  };
}

export interface AssignDto {
  planId?: number;
  billingCycle?: 'MONTHLY' | 'ANNUAL';
  startTrial?: boolean;
  overrides?: {
    maxUsers?: number | null;
    maxDevices?: number | null;
    deviceModelLimit?: number | null;
    allowedVendors?: string[] | null;
    features?: Record<string, boolean>;
  };
}

@Injectable()
export class SubscriptionsService {
  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
  ) {}

  private assertManage(user: AuthUser): void {
    if (user.scope !== 'PLATFORM') {
      throw new ForbiddenException('Only a platform administrator can manage subscriptions.');
    }
  }

  private recordAudit(user: AuthUser, action: string, tenantId: number, description: string): void {
    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      action,
      module: 'Platform Administration',
      description,
      resourceType: 'subscription',
      resourceId: String(tenantId),
      status: 'SUCCESS',
    });
  }

  private addMonths(from: Date, months: number): Date {
    const d = new Date(from);
    d.setMonth(d.getMonth() + months);
    return d;
  }

  /** Platform view of a tenant's subscription + entitlements + usage. */
  public async getForTenant(user: AuthUser, tenantId: number): Promise<Record<string, unknown>> {
    this.assertManage(user);
    const [entitlements, usage] = await Promise.all([
      this.entitlements.resolve(tenantId),
      this.entitlements.usage(tenantId),
    ]);
    return { entitlements, usage };
  }

  /** Assign or change a tenant's plan (upsert — one subscription per tenant). */
  public async assign(
    user: AuthUser,
    tenantId: number,
    dto: AssignDto,
  ): Promise<Record<string, unknown>> {
    this.assertManage(user);
    if (!dto.planId) throw new BadRequestException('A planId is required.');
    const planRows = (await this.db.query('SELECT * FROM plans WHERE id = ? LIMIT 1', [
      dto.planId,
    ])) as any[];
    const plan = planRows[0];
    if (!plan) throw new NotFoundException(`Plan ${dto.planId} not found`);

    const cycle = dto.billingCycle === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';
    const now = new Date();
    const trialDays = Number(plan.trial_days ?? 0);
    const useTrial = dto.startTrial && trialDays > 0;
    const periodEnd = useTrial
      ? new Date(now.getTime() + trialDays * 86400000)
      : this.addMonths(now, cycle === 'ANNUAL' ? 12 : 1);
    const status = useTrial ? 'TRIAL' : 'ACTIVE';
    const ov = dto.overrides ?? {};

    await this.db.query(
      `INSERT INTO subscriptions
         (tenant_id, plan_id, status, billing_cycle, current_period_start, current_period_end,
          trial_ends_at, grace_until, canceled_at,
          override_max_users, override_max_devices, override_device_model_limit, override_allowed_vendors, override_features)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         plan_id = VALUES(plan_id), status = VALUES(status), billing_cycle = VALUES(billing_cycle),
         current_period_start = VALUES(current_period_start), current_period_end = VALUES(current_period_end),
         trial_ends_at = VALUES(trial_ends_at), grace_until = NULL, canceled_at = NULL,
         override_max_users = VALUES(override_max_users), override_max_devices = VALUES(override_max_devices),
         override_device_model_limit = VALUES(override_device_model_limit),
         override_allowed_vendors = VALUES(override_allowed_vendors), override_features = VALUES(override_features)`,
      [
        tenantId,
        dto.planId,
        status,
        cycle,
        now,
        periodEnd,
        useTrial ? periodEnd : null,
        ov.maxUsers ?? null,
        ov.maxDevices ?? null,
        ov.deviceModelLimit ?? null,
        ov.allowedVendors ? JSON.stringify(ov.allowedVendors) : null,
        ov.features ? JSON.stringify(ov.features) : null,
      ],
    );
    this.recordAudit(
      user,
      'SUBSCRIPTION_ASSIGNED',
      tenantId,
      `Assigned plan "${plan.code}" (${cycle}${useTrial ? `, ${trialDays}-day trial` : ''}).`,
    );
    return this.getForTenant(user, tenantId);
  }

  /** Extend the current period (and clear any expiry) by N days. */
  public async extend(
    user: AuthUser,
    tenantId: number,
    days: number,
  ): Promise<Record<string, unknown>> {
    this.assertManage(user);
    const d = Math.max(1, Math.min(Number(days) || 0, 3650));
    const rows = (await this.db.query(
      'SELECT current_period_end FROM subscriptions WHERE tenant_id = ? LIMIT 1',
      [tenantId],
    )) as any[];
    if (!rows[0]) throw new NotFoundException('This tenant has no subscription to extend.');
    const base = rows[0].current_period_end ? new Date(rows[0].current_period_end) : new Date();
    const from = base.getTime() > Date.now() ? base : new Date();
    const end = new Date(from.getTime() + d * 86400000);
    await this.db.query(
      "UPDATE subscriptions SET current_period_end = ?, grace_until = NULL, status = 'ACTIVE' WHERE tenant_id = ?",
      [end, tenantId],
    );
    this.recordAudit(user, 'SUBSCRIPTION_EXTENDED', tenantId, `Extended by ${d} days.`);
    return this.getForTenant(user, tenantId);
  }

  /** Cancel: keeps access until the current period ends, then it expires. */
  public async cancel(user: AuthUser, tenantId: number): Promise<Record<string, unknown>> {
    this.assertManage(user);
    const res = (await this.db.query(
      "UPDATE subscriptions SET status = 'CANCELED', canceled_at = NOW(6) WHERE tenant_id = ?",
      [tenantId],
    )) as any;
    if (!res?.affectedRows)
      throw new NotFoundException('This tenant has no subscription to cancel.');
    this.recordAudit(user, 'SUBSCRIPTION_CANCELED', tenantId, 'Subscription canceled.');
    return this.getForTenant(user, tenantId);
  }

  /** Tenant-facing: the caller's own plan, usage and near-limit warnings. */
  public async myEntitlements(user: AuthUser): Promise<Record<string, unknown>> {
    // The ACTIVE tenant: a platform admin on a tenant workspace host sees THAT
    // workspace's plan; a true tenant and an unconfined platform admin see their own.
    const tenantId = resolveWriteTenantId(toTenantContext(user), user.tenantId);
    if (tenantId == null) {
      return { entitlements: await this.entitlements.resolve(null), usage: null, warnings: [] };
    }
    const [entitlements, usage] = await Promise.all([
      this.entitlements.resolve(tenantId),
      this.entitlements.usage(tenantId),
    ]);
    const warnings: string[] = [];
    const near = (used: number, max: number | null, label: string) => {
      if (max != null && max > 0 && used / max >= 0.8) {
        warnings.push(
          `You are using ${used} of ${max} ${label} (${Math.round((used / max) * 100)}%).`,
        );
      }
    };
    near(usage.users, entitlements.maxUsers, 'users');
    near(usage.devices, entitlements.maxDevices, 'devices');
    near(usage.deviceModels, entitlements.deviceModelLimit, 'device models');
    if (entitlements.suspended) {
      warnings.unshift(
        'This workspace is suspended by the platform — changes and webhook delivery are paused until it is reactivated. Contact support.',
      );
    } else if (entitlements.hasSubscription && !entitlements.active) {
      warnings.push('Your subscription has expired — renew to continue creating or syncing.');
    }
    return { entitlements, usage, warnings, nextPayment: computeNextPayment(entitlements) };
  }
}
