import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  SetMetadata,
  Inject,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  EntitlementsService,
  ENTITLEMENT_ERROR,
  type FeatureCode,
} from './entitlements.service.js';
import { type AuthUser } from '../auth/auth.types.js';
import { AuditService } from '../audit/audit.service.js';
import { buildOverrideAuditEntry, SUBSCRIPTION_OVERRIDE_ACTION } from './override-audit.js';

export const REQUIRE_FEATURE_KEY = 'requireFeature';

export { SUBSCRIPTION_OVERRIDE_ACTION };

/**
 * Gates a route behind a subscription feature flag (Phase 3). Tenants without a
 * subscription are always allowed (grandfathered). PLATFORM scope (super admin)
 * is allowed for support operations, but every time that bypass actually
 * overrides a tenant's plan (feature missing or subscription expired) it is
 * written to the audit log — the override is explicit and auditable, never
 * silent. Use with `@UseGuards(FeatureGuard)` so it runs after the auth guards.
 */
export const RequireFeature = (feature: FeatureCode) => SetMetadata(REQUIRE_FEATURE_KEY, feature);

interface GuardRequest {
  user?: AuthUser;
  method?: string;
  url?: string;
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}

@Injectable()
export class FeatureGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const feature = this.reflector.getAllAndOverride<FeatureCode | undefined>(REQUIRE_FEATURE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!feature) return true;

    const req = context.switchToHttp().getRequest<GuardRequest>();
    const user = req.user;
    if (!user) return true;
    if (user.scope === 'PLATFORM') {
      // Platform bypass is kept (support), but audited when it overrides a plan.
      await this.auditPlatformOverride(user, feature, req);
      return true;
    }
    if (user.tenantId == null) return true; // no tenant resolved → do not block

    // Record the feature use (every tenant, even those with no subscription) for
    // usage analytics — fire-and-forget, never blocks the action.
    this.entitlements.recordFeatureUse(user.tenantId, feature, user.id);

    const e = await this.entitlements.resolve(user.tenantId);
    // A platform suspension applies even to grandfathered (no-plan) tenants.
    if (e.suspended) {
      throw EntitlementsService.toForbidden(EntitlementsService.suspendedViolation(e.planCode));
    }
    if (!e.hasSubscription) return true; // grandfathered
    if (!e.active) {
      throw new ForbiddenException({
        message:
          'Your subscription has expired. Renew it to continue — existing data stays available to view.',
        error: ENTITLEMENT_ERROR.SUBSCRIPTION_EXPIRED,
      });
    }
    if (!e.features[feature]) {
      throw new ForbiddenException({
        message: `Your plan does not include this feature (${feature}).`,
        error: ENTITLEMENT_ERROR.FEATURE_NOT_IN_PLAN,
        details: { feature },
      });
    }
    return true;
  }

  /**
   * Writes a SUBSCRIPTION_OVERRIDE audit entry when a platform admin uses a
   * feature that the target workspace tenant would NOT be allowed to use. Only
   * real overrides are logged (unconfined platform calls, grandfathered tenants
   * and in-plan features are not), keeping the trail meaningful. Never throws.
   */
  private async auditPlatformOverride(
    user: AuthUser,
    feature: FeatureCode,
    req: GuardRequest,
  ): Promise<void> {
    const targetTenantId = user.workspaceTenantId ?? null;
    if (targetTenantId == null || !this.audit) return;
    try {
      const e = await this.entitlements.resolve(targetTenantId);
      if (!e.suspended && !e.hasSubscription) return; // grandfathered — nothing overridden
      const reason = e.suspended
        ? ENTITLEMENT_ERROR.WORKSPACE_SUSPENDED
        : !e.active
          ? ENTITLEMENT_ERROR.SUBSCRIPTION_EXPIRED
          : !e.features[feature]
            ? ENTITLEMENT_ERROR.FEATURE_NOT_IN_PLAN
            : null;
      if (!reason) return; // the tenant could do this itself — not an override

      const ua = req.headers?.['user-agent'];
      this.audit.record(
        buildOverrideAuditEntry({
          actor: user,
          tenantId: targetTenantId,
          resource: feature,
          resourceType: 'feature',
          reason,
          planCode: e.planCode,
          route: `${req.method ?? ''} ${req.url ?? ''}`.trim(),
          ipAddress: req.ip ?? null,
          userAgent: Array.isArray(ua) ? ua[0] : (ua ?? null),
        }),
      );
    } catch {
      /* auditing must never block the platform action */
    }
  }
}
