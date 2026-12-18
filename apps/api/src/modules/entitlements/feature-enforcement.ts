import { type TenantContext } from '../auth/auth.types.js';
import { activeTenantScope } from '../auth/tenant-scope.js';
import { type AuditEntry } from '../audit/audit.service.js';
import { EntitlementsService, type FeatureCode } from './entitlements.service.js';
import { buildOverrideAuditEntry } from './override-audit.js';

/**
 * Service-level plan-feature check for a write on a tenant-owned row (the
 * per-row counterpart of FeatureGuard). Requires `feature` on an unexpired plan
 * for the tenant that OWNS the row:
 *  - tenant caller → 403 (SUBSCRIPTION_EXPIRED / FEATURE_NOT_IN_PLAN);
 *  - platform admin confined to a workspace → allowed, SUBSCRIPTION_OVERRIDE audited;
 *  - no context / unconfined platform admin → not checked (platform scope);
 *  - tenant with no subscription → allowed (grandfathered, via featureViolation).
 * Call it AFTER the ownership lookup so a foreign row is still a 404.
 */
export async function enforceRowFeature(opts: {
  entitlements: EntitlementsService;
  audit?: { record(entry: AuditEntry): void } | null;
  tenant: TenantContext | undefined;
  /** tenant_id of the row being acted on (falls back to the caller's workspace). */
  rowTenantId: unknown;
  feature: FeatureCode;
  /** What was attempted, recorded on an override (e.g. `integrations.test`). */
  action: string;
}): Promise<void> {
  const { tenant } = opts;
  if (!tenant) return;
  const active = activeTenantScope(tenant);
  if (active.all) return;
  const tenantId = opts.rowTenantId != null ? Number(opts.rowTenantId) : active.tenantId;
  if (tenantId == null) return;

  const v = await opts.entitlements.featureViolation(tenantId, opts.feature);
  if (!v) return;
  if (tenant.scope !== 'PLATFORM') throw EntitlementsService.toForbidden(v);
  opts.audit?.record(
    buildOverrideAuditEntry({
      actor: { id: tenant.userId },
      tenantId,
      resource: opts.feature, // same shape as FeatureGuard's feature overrides
      resourceType: 'feature',
      reason: v.error,
      planCode: v.planCode,
      details: { ...(v.details ?? {}), action: opts.action },
    }),
  );
}

/**
 * Expiry counterpart of `enforceRowFeature` for writes that need no plan
 * feature, only an unexpired subscription (the confirmed expiry rule: an expired
 * tenant keeps read access, mutating writes are blocked). Same scoping:
 *  - tenant caller → 403 SUBSCRIPTION_EXPIRED;
 *  - platform admin confined to a workspace → allowed, SUBSCRIPTION_OVERRIDE audited;
 *  - no context / unconfined platform admin / grandfathered tenant → not checked.
 * Do NOT call it for access-removal actions (delete, revoke, narrowing).
 */
export async function enforceTenantActive(opts: {
  entitlements: EntitlementsService;
  audit?: { record(entry: AuditEntry): void } | null;
  tenant: TenantContext | undefined;
  /** What was attempted, recorded on an override (e.g. `roles.create`). */
  action: string;
}): Promise<void> {
  const { tenant } = opts;
  if (!tenant) return;
  const active = activeTenantScope(tenant);
  if (active.all || active.tenantId == null) return;

  const v = await opts.entitlements.activeViolation(active.tenantId);
  if (!v) return;
  if (tenant.scope !== 'PLATFORM') throw EntitlementsService.toForbidden(v);
  opts.audit?.record(
    buildOverrideAuditEntry({
      actor: { id: tenant.userId },
      tenantId: active.tenantId,
      resource: opts.action,
      resourceType: 'limit',
      reason: v.error,
      planCode: v.planCode,
      details: { ...(v.details ?? {}), action: opts.action },
    }),
  );
}
