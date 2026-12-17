import { isSubscriptionUsable, isTenantSuspended, resolveFeatureFlag } from '@attendance/contracts';
import { type DatabaseClient } from '@attendance/database';

/** The plan feature that pays for outbound webhook delivery. */
export const WEBHOOK_FEATURE = 'webhooks';

/** One row per organization of a tenant (with its subscription, if any). */
export interface DeliveryPauseRow {
  organization_id: number;
  tenant_id: number;
  /** Tenant lifecycle status; SUSPENDED/ARCHIVED holds delivery regardless of plan. */
  tenant_status?: string | null;
  /** 0 when the tenant has no subscription (grandfathered). Omitted = subscribed. */
  has_subscription?: number | string | boolean | null;
  grace_until: Date | string | null;
  current_period_end: Date | string | null;
  override_features: Record<string, unknown> | string | null;
  /** plan_features.enabled for `webhooks` on the subscription's plan (null = no row). */
  plan_webhooks: number | string | null;
}

/**
 * True when a tenant's webhook delivery must be PAUSED:
 *  - the platform suspended/archived the workspace (any plan, or none), or
 *  - the subscription is no longer usable (past grace / period end), or
 *  - its plan (⊕ overrides) does not include `webhooks`.
 * Every half comes from the shared rules in `@attendance/contracts`, which
 * `EntitlementsService` also uses — so the dispatcher and the API cannot disagree.
 * A tenant with NO subscription (and not suspended) is grandfathered → delivers.
 */
export function isWebhookDeliveryPaused(row: DeliveryPauseRow, now = Date.now()): boolean {
  if (isTenantSuspended(row.tenant_status)) return true;
  const subscribed =
    row.has_subscription === undefined ||
    row.has_subscription === true ||
    Number(row.has_subscription) === 1;
  if (!subscribed) return false;
  if (!isSubscriptionUsable(row, now)) return true;
  return !resolveFeatureFlag(WEBHOOK_FEATURE, row.plan_webhooks, row.override_features);
}

/** Applies the pause rule to already-loaded rows at time `now`. */
export function pausedOrganizationIds(rows: DeliveryPauseRow[], now = Date.now()): number[] {
  return rows.filter((r) => isWebhookDeliveryPaused(r, now)).map((r) => Number(r.organization_id));
}

/**
 * Loads the rows the pause rule needs: one per organization of every tenant,
 * with the tenant's lifecycle status and its subscription (if any). Errors
 * propagate on purpose — see the dispatcher's fallback handling.
 */
export async function loadDeliveryPauseRows(db: DatabaseClient): Promise<DeliveryPauseRow[]> {
  const rows = (await db.query(
    `SELECT o.id AS organization_id, t.id AS tenant_id, t.status AS tenant_status,
            (s.tenant_id IS NOT NULL) AS has_subscription,
            s.grace_until, s.current_period_end, s.override_features,
            (SELECT pf.enabled FROM plan_features pf
              WHERE pf.plan_id = s.plan_id AND pf.feature_code = ? LIMIT 1) AS plan_webhooks
       FROM organizations o
       INNER JOIN tenants t ON t.id = o.tenant_id
       LEFT JOIN subscriptions s ON s.tenant_id = t.id`,
    [WEBHOOK_FEATURE],
  )) as unknown as DeliveryPauseRow[];
  if (!Array.isArray(rows)) throw new Error('Delivery-pause lookup returned no row set');
  return rows;
}

/**
 * Organization ids whose outbox events must NOT be claimed right now because
 * their tenant's webhook delivery is paused. The dispatcher excludes them from
 * the claim, so those events simply stay PENDING (no attempt burned, never
 * marked PUBLISHED) and are delivered automatically once the tenant renews,
 * regains the feature or is reactivated by the platform — at-least-once is preserved, the backlog is held.
 *
 * Errors propagate on purpose: if this lookup fails the poll claims nothing
 * (no wrongful delivery, no loss) and the next poll retries.
 */
export async function loadPausedOrganizationIds(
  db: DatabaseClient,
  now = Date.now(),
): Promise<number[]> {
  return pausedOrganizationIds(await loadDeliveryPauseRows(db), now);
}
