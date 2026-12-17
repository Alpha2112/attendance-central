/**
 * Subscription entitlement rules — the SINGLE source of truth shared by the API
 * (`EntitlementsService`, which answers "may this request proceed?") and the
 * outbox dispatcher (which answers "may this tenant's webhooks be delivered?").
 * Both must agree, so neither re-implements these; they only fetch rows.
 *
 * Pure functions, no I/O, no plan names/prices/limits baked in.
 */

type DateLike = Date | string | null | undefined;

/** The minimal subscription columns the rules read. */
export interface SubscriptionWindow {
  grace_until?: DateLike;
  current_period_end?: DateLike;
}

const toTime = (v: DateLike): number | null => {
  if (v == null || v === '') return null;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
};

/**
 * The instant after which the subscription stops being usable: `grace_until`
 * when set, else `current_period_end`, else never (null). A CANCELED
 * subscription therefore stays usable until its period end.
 */
export function subscriptionBlockAfter(s: SubscriptionWindow): number | null {
  return toTime(s.grace_until) ?? toTime(s.current_period_end);
}

/** True while the subscription is usable (now ≤ block-after, or no end at all). */
export function isSubscriptionUsable(s: SubscriptionWindow, now: number = Date.now()): boolean {
  const blockAfter = subscriptionBlockAfter(s);
  return blockAfter == null || now <= blockAfter;
}

/** Parses a JSON column that mysql2 may return as an object or a string. */
export function parseJsonColumn(v: unknown): Record<string, unknown> | null {
  if (v == null) return null;
  if (typeof v === 'string') {
    try {
      const parsed: unknown = JSON.parse(v);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return typeof v === 'object' ? (v as Record<string, unknown>) : null;
}

/**
 * Resolves one feature flag: the subscription's `override_features[feature]`
 * when that key is present, else the plan's `plan_features.enabled` (1 = on),
 * else OFF — a plan with no row for the feature does not include it.
 */
export function resolveFeatureFlag(
  feature: string,
  planEnabled: number | string | boolean | null | undefined,
  overrideFeatures: unknown,
): boolean {
  const overrides = parseJsonColumn(overrideFeatures);
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, feature)) {
    return Boolean(overrides[feature]);
  }
  return planEnabled != null && Number(planEnabled) === 1;
}

/**
 * Tenant lifecycle statuses set by the PLATFORM (tenant-management
 * `setLifecycle`) that stop the workspace: writes are refused (reads, sign-in
 * and device ingestion continue, so no data is lost) and outbound webhook
 * delivery is held until a platform admin reactivates it. Self-service billing
 * (payment, activation code) can never lift them.
 */
export const SUSPENDED_TENANT_STATUSES = ['SUSPENDED', 'ARCHIVED'] as const;

/** True when the tenant's lifecycle status stops the workspace (case-insensitive). */
export function isTenantSuspended(status: unknown): boolean {
  return (SUSPENDED_TENANT_STATUSES as readonly string[]).includes(
    String(status ?? '').toUpperCase(),
  );
}
