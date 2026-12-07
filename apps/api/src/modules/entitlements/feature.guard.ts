import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  SetMetadata,
  Inject,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { EntitlementsService, type FeatureCode } from './entitlements.service.js';
import { type AuthUser } from '../auth/auth.types.js';

export const REQUIRE_FEATURE_KEY = 'requireFeature';

/**
 * Gates a route behind a subscription feature flag (Phase 3). PLATFORM scope and
 * tenants without a subscription are always allowed (grandfathered). Use with
 * `@UseGuards(FeatureGuard)` so it runs after the global auth guards.
 */
export const RequireFeature = (feature: FeatureCode) => SetMetadata(REQUIRE_FEATURE_KEY, feature);

@Injectable()
export class FeatureGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const feature = this.reflector.getAllAndOverride<FeatureCode | undefined>(REQUIRE_FEATURE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!feature) return true;

    const req = context.switchToHttp().getRequest<{ user?: AuthUser }>();
    const user = req.user;
    if (!user || user.scope === 'PLATFORM') return true; // platform bypasses
    if (user.tenantId == null) return true; // no tenant resolved → do not block

    // Record the feature use (every tenant, even those with no subscription) for
    // usage analytics — fire-and-forget, never blocks the action.
    this.entitlements.recordFeatureUse(user.tenantId, feature, user.id);

    const e = await this.entitlements.resolve(user.tenantId);
    if (!e.hasSubscription) return true; // grandfathered
    if (!e.active) {
      throw new ForbiddenException(
        'Your subscription has expired. Renew it to continue — existing data stays available to view.',
      );
    }
    if (!e.features[feature]) {
      throw new ForbiddenException(`Your plan does not include this feature (${feature}).`);
    }
    return true;
  }
}
