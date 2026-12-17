import { type AuditEntry } from '../audit/audit.service.js';

/** Audit action recorded whenever a platform admin acts past a tenant's plan. */
export const SUBSCRIPTION_OVERRIDE_ACTION = 'SUBSCRIPTION_OVERRIDE';

export interface OverrideAuditInput {
  /** The platform admin. Name/email/roles are optional (services only know the id). */
  actor: { id: number; email?: string | null; fullName?: string | null; roles?: string[] };
  /** The workspace tenant whose plan was overridden. */
  tenantId: number;
  /** What was overridden: a feature code, or the limited action (e.g. `devices.create`). */
  resource: string;
  resourceType: 'feature' | 'limit';
  /** The entitlement error the tenant itself would have received. */
  reason: string;
  planCode: string | null;
  /** Extra context, e.g. `{ used, limit }` for a limit override. */
  details?: Record<string, unknown>;
  route?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/**
 * Builds the single, consistent SUBSCRIPTION_OVERRIDE audit entry used for every
 * platform-admin override — feature gates (FeatureGuard) and resource limits
 * (e.g. device count/vendor/model). One shape keeps the trail queryable.
 */
export function buildOverrideAuditEntry(input: OverrideAuditInput): AuditEntry {
  const who = input.actor.email || `user #${input.actor.id}`;
  return {
    tenantId: input.tenantId,
    actorType: 'USER',
    actorId: String(input.actor.id),
    actorName: input.actor.fullName || input.actor.email || null,
    actorRole: input.actor.roles?.[0] ?? 'PLATFORM',
    action: SUBSCRIPTION_OVERRIDE_ACTION,
    module: 'Subscriptions',
    description: `Platform admin ${who} overrode ${input.resourceType} "${input.resource}" on tenant #${input.tenantId} (${input.reason}).`,
    resourceType: input.resourceType,
    resourceId: input.resource,
    afterState: {
      [input.resourceType]: input.resource,
      reason: input.reason,
      planCode: input.planCode,
      ...(input.route ? { route: input.route } : {}),
      ...(input.details ?? {}),
    },
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
    status: 'WARNING',
  };
}
