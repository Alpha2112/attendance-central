import { Module } from '@nestjs/common';
import { RegistryService } from './registry.service.js';
import { TenantsController } from './tenants.controller.js';
import { OrganizationsController } from './organizations.controller.js';
import { TenantProfileController } from './tenant-profile.controller.js';

@Module({
  controllers: [TenantsController, OrganizationsController, TenantProfileController],
  providers: [RegistryService],
  exports: [RegistryService],
})
export class RegistryModule {}
