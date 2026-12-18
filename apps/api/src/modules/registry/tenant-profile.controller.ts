import { Controller, Get, Patch, Body, Inject } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { RegistryService } from './registry.service.js';
import { TenantProfileUpdateSchema } from './dto/registry.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { RequirePermissions, CurrentTenant } from '../auth/decorators.js';
import { type TenantContext } from '../auth/auth.types.js';

/**
 * Tenant self-service profile (Phase 2). A tenant admin views and edits their
 * OWN tenant (name + contact email); code and status stay platform-controlled.
 * Scoped entirely to the caller's tenant via TenantContext.
 */
@ApiTags('Tenant Profile')
@ApiBearerAuth()
@Controller(['tenant', 'api/v1/tenant'])
export class TenantProfileController {
  constructor(@Inject(RegistryService) private readonly registry: RegistryService) {}

  @Get('profile')
  @RequirePermissions('organizations.view')
  @ApiOperation({ summary: "The caller's own tenant profile" })
  public getProfile(@CurrentTenant() tenant: TenantContext) {
    return this.registry.getTenantProfile(tenant);
  }

  @Patch('profile')
  @RequirePermissions('organizations.edit')
  @ApiOperation({ summary: "Update the caller's own tenant name / contact email" })
  public updateProfile(
    @Body(zodBody(TenantProfileUpdateSchema)) dto: { name?: string; contactEmail?: string | null },
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.registry.updateTenantProfile(tenant, dto);
  }
}
