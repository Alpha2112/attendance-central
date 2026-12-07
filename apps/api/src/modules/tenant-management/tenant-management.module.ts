import { Module } from '@nestjs/common';
import { TenantManagementController } from './tenant-management.controller.js';
import { TenantManagementService } from './tenant-management.service.js';
import { RegistrationModule } from '../registration/registration.module.js';
import { SubdomainModule } from '../subdomain/subdomain.module.js';

/**
 * Platform-admin Tenant Management console (Phase 2.5). Reuses RegistrationService
 * (provisioning + invites) and the global Mailer/Tokens/Audit services.
 */
@Module({
  imports: [RegistrationModule, SubdomainModule],
  controllers: [TenantManagementController],
  providers: [TenantManagementService],
})
export class TenantManagementModule {}
