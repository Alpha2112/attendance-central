/* eslint-disable @typescript-eslint/no-explicit-any */
import { Injectable, Inject, ForbiddenException } from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';

export const FEATURE_CODES = [
  'manual_sync',
  'bulk_import',
  'webhooks',
  'manual_webhook_delivery',
  'punch_log_recovery',
] as const;
export type FeatureCode = (typeof FEATURE_CODES)[number];

export interface Entitlements {
  hasSubscription: boolean;
  planCode: string | null;
  planName: string | null;
  status: string | null;
  /** usable right now (not expired past grace). No subscription → always true. */
  active: boolean;
  maxUsers: number | null; // null = unlimited
  maxDevices: number | null;
  deviceModelLimit: number | null;
  allowedVendors: string[] | null; // null = all
  features: Record<string, boolean>;
  billingCycle: string | null;
  currentPeriodEnd: string | null;
  trialEndsAt: string | null;
  graceUntil: string | null;
  /** The active plan's recurring price (null = unknown / no plan). */
  priceMonthly: number | null;
  priceAnnual: number | null;
  currency: string | null;
}

export interface Usage {
  users: number;
  devices: number;
  deviceModels: number;
  punchLogs: number;
}

/**
 * Resolves a tenant's effective subscription entitlements (plan ⊕ overrides) and
 * enforces them (SaaS Phase 3).
 *
 * Policy: a tenant with NO subscription keeps unlimited access and every feature
 * (grandfathers all existing tenants). Limits engage only once a plan is assigned.
 * An expired subscription past its grace period blocks writes; reads are untouched.
 * The caller skips enforcement for PLATFORM scope (super admin).
 */
@Injectable()
export class EntitlementsService {
  constructor(@Inject(DatabaseClient) private readonly db: DatabaseClient) {}

  private readonly UNLIMITED: Entitlements = {
    hasSubscription: false,
    planCode: null,
    planName: null,
    status: null,
    active: true,
    maxUsers: null,
    maxDevices: null,
    deviceModelLimit: null,
    allowedVendors: null,
    features: Object.fromEntries(FEATURE_CODES.map((f) => [f, true])),
    billingCycle: null,
    currentPeriodEnd: null,
    trialEndsAt: null,
    graceUntil: null,
    priceMonthly: null,
    priceAnnual: null,
    currency: null,
  };

  private parseJson(v: unknown): any {
    if (v == null) return null;
    if (typeof v === 'string') {
      try {
        return JSON.parse(v);
      } catch {
        return null;
      }
    }
    return v;
  }

  public async resolve(tenantId: number | null | undefined): Promise<Entitlements> {
    if (tenantId == null) return { ...this.UNLIMITED };
    const rows = (await this.db.query(
      `SELECT s.*, p.code AS plan_code, p.name AS plan_name,
              p.max_users AS p_max_users, p.max_devices AS p_max_devices,
              p.device_model_limit AS p_model_limit, p.allowed_vendors AS p_vendors,
              p.price_monthly AS p_price_monthly, p.price_annual AS p_price_annual,
              p.currency AS p_currency
       FROM subscriptions s LEFT JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = ? LIMIT 1`,
      [tenantId],
    )) as any[];
    const s = rows[0];
    if (!s) return { ...this.UNLIMITED };

    // Plan feature flags, overridable per subscription.
    const featRows = (await this.db.query(
      'SELECT feature_code, enabled FROM plan_features WHERE plan_id = ?',
      [s.plan_id],
    )) as any[];
    const features: Record<string, boolean> = Object.fromEntries(
      FEATURE_CODES.map((f) => [f, false]),
    );
    for (const r of featRows) features[r.feature_code] = Number(r.enabled) === 1;
    const overrideFeatures = this.parseJson(s.override_features);
    if (overrideFeatures && typeof overrideFeatures === 'object') {
      for (const [k, val] of Object.entries(overrideFeatures)) features[k] = Boolean(val);
    }

    const num = (v: unknown): number | null => (v == null ? null : Number(v));
    const maxUsers =
      s.override_max_users != null ? Number(s.override_max_users) : num(s.p_max_users);
    const maxDevices =
      s.override_max_devices != null ? Number(s.override_max_devices) : num(s.p_max_devices);
    const deviceModelLimit =
      s.override_device_model_limit != null
        ? Number(s.override_device_model_limit)
        : num(s.p_model_limit);
    const vendors =
      this.parseJson(s.override_allowed_vendors) ?? this.parseJson(s.p_vendors) ?? null;

    // Usable until grace_until (or period end). CANCELED stays usable until period end.
    const blockAfter: Date | null = s.grace_until
      ? new Date(s.grace_until)
      : s.current_period_end
        ? new Date(s.current_period_end)
        : null;
    const active = blockAfter == null || Date.now() <= blockAfter.getTime();

    return {
      hasSubscription: true,
      planCode: s.plan_code ?? null,
      planName: s.plan_name ?? null,
      status: s.status,
      active,
      maxUsers,
      maxDevices,
      deviceModelLimit,
      allowedVendors: Array.isArray(vendors) ? vendors.map((x) => String(x).toUpperCase()) : null,
      features,
      billingCycle: s.billing_cycle ?? null,
      currentPeriodEnd: s.current_period_end ?? null,
      trialEndsAt: s.trial_ends_at ?? null,
      graceUntil: s.grace_until ?? null,
      priceMonthly: num(s.p_price_monthly),
      priceAnnual: num(s.p_price_annual),
      currency: s.p_currency ?? null,
    };
  }

  /** Record a feature invocation (fire-and-forget; never blocks the request). */
  public recordFeatureUse(tenantId: number, feature: string, userId?: number): void {
    void this.db
      .query('INSERT INTO usage_events (tenant_id, feature_code, actor_user_id) VALUES (?, ?, ?)', [
        tenantId,
        feature,
        userId ?? null,
      ])
      .catch(() => {
        /* usage logging must never break the action */
      });
  }

  /** Per-feature invocation counts over the last `days` days for a tenant. */
  public async featureUsageCounts(tenantId: number, days = 30): Promise<Record<string, number>> {
    const rows = (await this.db.query(
      `SELECT feature_code, COUNT(*) AS n FROM usage_events
       WHERE tenant_id = ? AND created_at >= DATE_SUB(NOW(6), INTERVAL ? DAY)
       GROUP BY feature_code`,
      [tenantId, days],
    )) as any[];
    const out: Record<string, number> = Object.fromEntries(FEATURE_CODES.map((f) => [f, 0]));
    for (const r of rows) out[r.feature_code] = Number(r.n);
    return out;
  }

  public async usage(tenantId: number): Promise<Usage> {
    const q = async (sql: string): Promise<number> => {
      const r = (await this.db.query(sql, [tenantId])) as any[];
      return Number(r[0]?.n ?? 0);
    };
    const [users, devices, deviceModels, punchLogs] = await Promise.all([
      q(
        `SELECT COUNT(*) AS n FROM users u JOIN organizations o ON o.id = u.organization_id WHERE o.tenant_id = ?`,
      ),
      q('SELECT COUNT(*) AS n FROM devices WHERE tenant_id = ?'),
      q(
        `SELECT COUNT(DISTINCT CONCAT(vendor, ':', COALESCE(model, ''))) AS n FROM devices WHERE tenant_id = ?`,
      ),
      q('SELECT COUNT(*) AS n FROM attendance_logs WHERE tenant_id = ?'),
    ]);
    return { users, devices, deviceModels, punchLogs };
  }

  // --------------------------------------------------------------------------
  // Assertions (no-op when there is no subscription; throws 403 on violation)
  // --------------------------------------------------------------------------

  private assertUsable(e: Entitlements): void {
    if (e.hasSubscription && !e.active) {
      throw new ForbiddenException(
        'Your subscription has expired. Renew it to continue — existing data stays available to view.',
      );
    }
  }

  public async assertActive(tenantId: number): Promise<void> {
    this.assertUsable(await this.resolve(tenantId));
  }

  public async assertFeature(tenantId: number, feature: FeatureCode): Promise<void> {
    const e = await this.resolve(tenantId);
    this.assertUsable(e);
    if (e.hasSubscription && !e.features[feature]) {
      throw new ForbiddenException(`Your plan does not include this feature (${feature}).`);
    }
  }

  public async assertCanAddUser(tenantId: number): Promise<void> {
    const e = await this.resolve(tenantId);
    this.assertUsable(e);
    if (e.maxUsers == null) return;
    const used = (await this.usage(tenantId)).users;
    if (used >= e.maxUsers) {
      throw new ForbiddenException(
        `User limit reached (${used}/${e.maxUsers}). Upgrade your plan to add more users.`,
      );
    }
  }

  public async assertCanAddDevice(tenantId: number): Promise<void> {
    const e = await this.resolve(tenantId);
    this.assertUsable(e);
    if (e.maxDevices == null) return;
    const used = (await this.usage(tenantId)).devices;
    if (used >= e.maxDevices) {
      throw new ForbiddenException(
        `Device limit reached (${used}/${e.maxDevices}). Upgrade your plan to register more devices.`,
      );
    }
  }

  public async assertDeviceModelAllowed(
    tenantId: number,
    vendor: string,
    model?: string | null,
  ): Promise<void> {
    const e = await this.resolve(tenantId);
    this.assertUsable(e);
    const v = (vendor || '').toUpperCase();
    if (e.allowedVendors && !e.allowedVendors.includes(v)) {
      throw new ForbiddenException(`Your plan does not allow ${vendor} devices.`);
    }
    if (e.deviceModelLimit != null) {
      const key = `${v}:${(model || '').toString()}`;
      const rows = (await this.db.query(
        `SELECT DISTINCT CONCAT(UPPER(vendor), ':', COALESCE(model, '')) AS k FROM devices WHERE tenant_id = ?`,
        [tenantId],
      )) as any[];
      const existing = new Set(rows.map((r) => String(r.k)));
      if (!existing.has(key) && existing.size >= e.deviceModelLimit) {
        throw new ForbiddenException(
          `Device-model limit reached (${existing.size}/${e.deviceModelLimit}). Upgrade your plan to use more device models.`,
        );
      }
    }
  }
}
