/* eslint-disable @typescript-eslint/no-explicit-any */
import { Injectable, Inject, ForbiddenException } from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';
import {
  isSubscriptionUsable,
  isTenantSuspended,
  parseJsonColumn,
  resolveFeatureFlag,
} from '@attendance/contracts';
import { PLATFORM_ROLE } from '../auth/auth.types.js';

export const FEATURE_CODES = [
  'manual_sync',
  'bulk_import',
  'webhooks',
  'punch_log_recovery',
  'export',
] as const;

/**
 * Feature codes that were sold/seeded but are no longer offered or enforced.
 * Their `plan_features` rows are KEPT (no data deleted) but never written,
 * resolved or shown again. `manual_webhook_delivery` was never enforced —
 * manual resend is covered by `punch_log_recovery` (+ `webhooks`).
 */
export const RETIRED_FEATURE_CODES: ReadonlySet<string> = new Set(['manual_webhook_delivery']);
export type FeatureCode = (typeof FEATURE_CODES)[number];

/**
 * Machine-readable codes attached to the `error` field of every entitlement
 * 403 (surfaced to the client as `error.code` by GlobalHttpExceptionFilter).
 * Lets the dashboard tell a subscription restriction apart from a permission
 * denial and show the right message + upgrade/renew CTA. Values are a stable
 * contract shared with the dashboard — do not rename without updating the UI.
 */
export const ENTITLEMENT_ERROR = {
  SUBSCRIPTION_EXPIRED: 'SUBSCRIPTION_EXPIRED',
  /** The platform suspended/archived the workspace — writes stop until reactivated. */
  WORKSPACE_SUSPENDED: 'WORKSPACE_SUSPENDED',
  FEATURE_NOT_IN_PLAN: 'FEATURE_NOT_IN_PLAN',
  USER_LIMIT_REACHED: 'USER_LIMIT_REACHED',
  DEVICE_LIMIT_REACHED: 'DEVICE_LIMIT_REACHED',
  DEVICE_MODEL_LIMIT_REACHED: 'DEVICE_MODEL_LIMIT_REACHED',
  VENDOR_NOT_ALLOWED: 'VENDOR_NOT_ALLOWED',
} as const;
export type EntitlementErrorCode = (typeof ENTITLEMENT_ERROR)[keyof typeof ENTITLEMENT_ERROR];

/**
 * A subscription rule an action would break: the 403 body (`message`, `error`
 * code, `details`) plus the plan it was evaluated against (for override audits;
 * never sent to the client).
 */
export interface EntitlementViolation {
  message: string;
  error: EntitlementErrorCode;
  details?: Record<string, unknown>;
  planCode: string | null;
}

export interface Entitlements {
  hasSubscription: boolean;
  planCode: string | null;
  planName: string | null;
  status: string | null;
  /** usable right now (not expired past grace). No subscription → always true. */
  active: boolean;
  /** Tenant lifecycle status (ACTIVE | PENDING | SUSPENDED | ARCHIVED), null if unknown. */
  tenantStatus: string | null;
  /**
   * The platform suspended/archived the workspace. Independent of the plan (applies
   * to grandfathered tenants too): every write is refused, reads stay available.
   */
  suspended: boolean;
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
    tenantStatus: null,
    suspended: false,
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

  /**
   * `db` lets a caller run the lookup on its own transaction connection (see
   * `bindToConnection`); it defaults to the pool.
   */
  public async resolve(
    tenantId: number | null | undefined,
    db: DatabaseClient = this.db,
  ): Promise<Entitlements> {
    if (tenantId == null) return { ...this.UNLIMITED };
    // Driven from `tenants` so the lifecycle status is known even without a
    // subscription (a suspended grandfathered tenant is still suspended).
    const rows = (await db.query(
      `SELECT s.*, p.code AS plan_code, p.name AS plan_name,
              p.max_users AS p_max_users, p.max_devices AS p_max_devices,
              p.device_model_limit AS p_model_limit, p.allowed_vendors AS p_vendors,
              p.price_monthly AS p_price_monthly, p.price_annual AS p_price_annual,
              p.currency AS p_currency, t.status AS tenant_status
       FROM tenants t
       LEFT JOIN subscriptions s ON s.tenant_id = t.id
       LEFT JOIN plans p ON p.id = s.plan_id
       WHERE t.id = ? LIMIT 1`,
      [tenantId],
    )) as any[];
    const s = rows[0];
    if (!s) return { ...this.UNLIMITED };
    const tenantStatus = s.tenant_status == null ? null : String(s.tenant_status);
    const lifecycle = { tenantStatus, suspended: isTenantSuspended(tenantStatus) };
    // LEFT JOIN: no subscription → every s.* column is NULL (status is NOT NULL).
    if (s.status == null && s.plan_id == null) return { ...this.UNLIMITED, ...lifecycle };

    // Plan feature flags, overridable per subscription.
    const featRows = (await db.query(
      'SELECT feature_code, enabled FROM plan_features WHERE plan_id = ?',
      [s.plan_id],
    )) as any[];
    // Each flag resolves through the shared rule (also used by the outbox
    // dispatcher's delivery pause), so API gating and delivery can't drift.
    const planEnabled = new Map<string, unknown>(featRows.map((r) => [r.feature_code, r.enabled]));
    const overrideFeatures = parseJsonColumn(s.override_features);
    const codes = new Set<string>(
      [...FEATURE_CODES, ...planEnabled.keys(), ...Object.keys(overrideFeatures ?? {})].filter(
        (c) => !RETIRED_FEATURE_CODES.has(c),
      ),
    );
    const features: Record<string, boolean> = {};
    for (const code of codes) {
      features[code] = resolveFeatureFlag(
        code,
        planEnabled.get(code) as number | null | undefined,
        overrideFeatures,
      );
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

    // Usable until grace_until (or period end); CANCELED stays usable until period end.
    const active = isSubscriptionUsable(s);

    return {
      hasSubscription: true,
      planCode: s.plan_code ?? null,
      planName: s.plan_name ?? null,
      status: s.status,
      active,
      ...lifecycle,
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
    const [users, devices, deviceModels, punchLogs] = await Promise.all([
      this.countUsers(tenantId),
      this.countDevices(tenantId),
      this.count(
        `SELECT COUNT(DISTINCT CONCAT(vendor, ':', COALESCE(model, ''))) AS n FROM devices WHERE tenant_id = ?`,
        tenantId,
      ),
      this.count('SELECT COUNT(*) AS n FROM attendance_logs WHERE tenant_id = ?', tenantId),
    ]);
    return { users, devices, deviceModels, punchLogs };
  }

  private async count(sql: string, tenantId: number, db: DatabaseClient = this.db) {
    const r = (await db.query(sql, [tenantId])) as any[];
    return Number(r[0]?.n ?? 0);
  }

  /**
   * Billable seats: platform-admin (SUPER_ADMIN) accounts that happen to sit in a
   * tenant's organization never use up that tenant's paid user limit. Inactive
   * users DO count (otherwise deactivate→create would bypass the cap).
   */
  private countUsers(tenantId: number, db: DatabaseClient = this.db): Promise<number> {
    return this.count(
      `SELECT COUNT(*) AS n FROM users u JOIN organizations o ON o.id = u.organization_id
        WHERE o.tenant_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
             WHERE ur.user_id = u.id AND r.code = '${PLATFORM_ROLE}'
          )`,
      tenantId,
      db,
    );
  }

  private countDevices(tenantId: number, db: DatabaseClient = this.db): Promise<number> {
    return this.count('SELECT COUNT(*) AS n FROM devices WHERE tenant_id = ?', tenantId, db);
  }

  // --------------------------------------------------------------------------
  // Violation checks (non-throwing). Each returns the 403 body that WOULD be
  // raised, or null when allowed. Callers either throw it (tenants) or record an
  // audited override (platform admin acting inside a workspace). No-op (null)
  // for a tenant with no subscription (grandfathered).
  // --------------------------------------------------------------------------

  private expiredViolation(e: Entitlements): EntitlementViolation | null {
    // A platform suspension outranks every plan rule and applies with or
    // without a subscription.
    if (e.suspended) return EntitlementsService.suspendedViolation(e.planCode);
    if (e.hasSubscription && !e.active) {
      return {
        message:
          'Your subscription has expired. Renew it to continue — existing data stays available to view.',
        error: ENTITLEMENT_ERROR.SUBSCRIPTION_EXPIRED,
        planCode: e.planCode,
      };
    }
    return null;
  }

  /** The 403 body for a suspended/archived workspace (shared with FeatureGuard). */
  public static suspendedViolation(planCode: string | null): EntitlementViolation {
    return {
      message:
        'This workspace is suspended. Existing data stays available to view, but changes are disabled until a platform administrator reactivates it — contact support.',
      error: ENTITLEMENT_ERROR.WORKSPACE_SUSPENDED,
      planCode,
    };
  }

  /** Workspace usable right now: not suspended, and subscription not expired past grace. */
  public async activeViolation(
    tenantId: number,
    db: DatabaseClient = this.db,
  ): Promise<EntitlementViolation | null> {
    return this.expiredViolation(await this.resolve(tenantId, db));
  }

  /** Expired, or the plan (⊕ overrides) does not include `feature`. */
  public async featureViolation(
    tenantId: number,
    feature: FeatureCode,
    db: DatabaseClient = this.db,
  ): Promise<EntitlementViolation | null> {
    const e = await this.resolve(tenantId, db);
    const expired = this.expiredViolation(e);
    if (expired) return expired;
    if (e.hasSubscription && !e.features[feature]) {
      return {
        message: `Your plan does not include this feature (${feature}).`,
        error: ENTITLEMENT_ERROR.FEATURE_NOT_IN_PLAN,
        details: { feature },
        planCode: e.planCode,
      };
    }
    return null;
  }

  /**
   * Expired, or the billable user count is at/over the plan cap. Pass `db` (a
   * transaction-bound client) to count on the connection holding the tenant lock.
   */
  public async userAddViolation(
    tenantId: number,
    db: DatabaseClient = this.db,
  ): Promise<EntitlementViolation | null> {
    const e = await this.resolve(tenantId, db);
    const expired = this.expiredViolation(e);
    if (expired) return expired;
    if (e.maxUsers == null) return null;
    const used = await this.countUsers(tenantId, db);
    if (used >= e.maxUsers) {
      return {
        message: `User limit reached (${used}/${e.maxUsers}). Upgrade your plan to add more users.`,
        error: ENTITLEMENT_ERROR.USER_LIMIT_REACHED,
        details: { resource: 'users', used, limit: e.maxUsers },
        planCode: e.planCode,
      };
    }
    return null;
  }

  /** Expired, or the device count is at/over the plan cap. */
  public async deviceAddViolation(
    tenantId: number,
    db: DatabaseClient = this.db,
  ): Promise<EntitlementViolation | null> {
    const e = await this.resolve(tenantId, db);
    const expired = this.expiredViolation(e);
    if (expired) return expired;
    if (e.maxDevices == null) return null;
    const used = await this.countDevices(tenantId, db);
    if (used >= e.maxDevices) {
      return {
        message: `Device limit reached (${used}/${e.maxDevices}). Upgrade your plan to register more devices.`,
        error: ENTITLEMENT_ERROR.DEVICE_LIMIT_REACHED,
        details: { resource: 'devices', used, limit: e.maxDevices },
        planCode: e.planCode,
      };
    }
    return null;
  }

  /**
   * Expired, the vendor is not in the plan's allow-list, or using this
   * vendor+model would exceed the plan's distinct device-model cap.
   * `excludeDeviceId` leaves a device out of the model count — used when that
   * device itself is being changed, so its current model doesn't count twice.
   */
  public async deviceModelViolation(
    tenantId: number,
    vendor: string,
    model?: string | null,
    excludeDeviceId?: number,
    db: DatabaseClient = this.db,
  ): Promise<EntitlementViolation | null> {
    const e = await this.resolve(tenantId, db);
    const expired = this.expiredViolation(e);
    if (expired) return expired;
    const v = (vendor || '').toUpperCase();
    if (e.allowedVendors && !e.allowedVendors.includes(v)) {
      return {
        message: `Your plan does not allow ${vendor} devices.`,
        error: ENTITLEMENT_ERROR.VENDOR_NOT_ALLOWED,
        details: { vendor: v, allowedVendors: e.allowedVendors },
        planCode: e.planCode,
      };
    }
    if (e.deviceModelLimit != null) {
      const key = `${v}:${(model || '').toString()}`;
      const rows = (await db.query(
        `SELECT DISTINCT CONCAT(UPPER(vendor), ':', COALESCE(model, '')) AS k FROM devices WHERE tenant_id = ?${
          excludeDeviceId != null ? ' AND id <> ?' : ''
        }`,
        excludeDeviceId != null ? [tenantId, excludeDeviceId] : [tenantId],
      )) as any[];
      const existing = new Set(rows.map((r) => String(r.k)));
      if (!existing.has(key) && existing.size >= e.deviceModelLimit) {
        return {
          message: `Device-model limit reached (${existing.size}/${e.deviceModelLimit}). Upgrade your plan to use more device models.`,
          error: ENTITLEMENT_ERROR.DEVICE_MODEL_LIMIT_REACHED,
          details: { resource: 'deviceModels', used: existing.size, limit: e.deviceModelLimit },
          planCode: e.planCode,
        };
      }
    }
    return null;
  }

  // --------------------------------------------------------------------------
  // Assertions (throw the violation as a 403; no-op without a subscription)
  // --------------------------------------------------------------------------

  /** Raises a violation as a 403 with the machine-readable `error` code. */
  public static toForbidden(v: EntitlementViolation): ForbiddenException {
    return new ForbiddenException({
      message: v.message,
      error: v.error,
      ...(v.details ? { details: v.details } : {}),
    });
  }

  private throwIf(v: EntitlementViolation | null): void {
    if (v) throw EntitlementsService.toForbidden(v);
  }

  public async assertActive(tenantId: number): Promise<void> {
    this.throwIf(await this.activeViolation(tenantId));
  }

  public async assertFeature(tenantId: number, feature: FeatureCode): Promise<void> {
    this.throwIf(await this.featureViolation(tenantId, feature));
  }

  public async assertCanAddUser(tenantId: number): Promise<void> {
    this.throwIf(await this.userAddViolation(tenantId));
  }

  public async assertCanAddDevice(tenantId: number): Promise<void> {
    this.throwIf(await this.deviceAddViolation(tenantId));
  }

  public async assertDeviceModelAllowed(
    tenantId: number,
    vendor: string,
    model?: string | null,
    excludeDeviceId?: number,
  ): Promise<void> {
    this.throwIf(await this.deviceModelViolation(tenantId, vendor, model, excludeDeviceId));
  }
}
