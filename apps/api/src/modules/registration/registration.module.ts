import { Module } from '@nestjs/common';
import { RegistrationController } from './registration.controller.js';
import { RegistrationService } from './registration.service.js';
import { RateLimitGuard } from '../common/rate-limit.guard.js';
import { SubdomainModule } from '../subdomain/subdomain.module.js';

/**
 * Tenant registration & onboarding (Phase 2). Depends on the global MailerModule
 * and TokensModule. RateLimitGuard is provided here as a singleton so its
 * in-memory counters persist across requests.
 */
@Module({
  imports: [SubdomainModule],
  controllers: [RegistrationController],
  providers: [RegistrationService, RateLimitGuard],
  exports: [RegistrationService],
})
export class RegistrationModule {}
