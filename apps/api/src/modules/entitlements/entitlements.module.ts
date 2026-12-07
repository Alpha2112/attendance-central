import { Module, Global } from '@nestjs/common';
import { EntitlementsService } from './entitlements.service.js';
import { FeatureGuard } from './feature.guard.js';

/** Global subscription-entitlement resolution + enforcement (Phase 3). */
@Global()
@Module({
  providers: [EntitlementsService, FeatureGuard],
  exports: [EntitlementsService, FeatureGuard],
})
export class EntitlementsModule {}
