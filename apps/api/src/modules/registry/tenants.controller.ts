import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
  Inject,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { RegistryService, type UpsertTenantDto } from './registry.service.js';
import { UpsertTenantSchema } from './dto/registry.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { RequirePermissions, CurrentTenant } from '../auth/decorators.js';
import { type TenantContext } from '../auth/auth.types.js';

@ApiTags('Tenants')
@Controller(['tenants', 'api/v1/tenants'])
export class TenantsController {
  constructor(@Inject(RegistryService) private readonly registry: RegistryService) {}

  @Get()
  @RequirePermissions('tenants.view')
  @ApiOperation({ summary: 'List all tenants (with organization counts)' })
  @ApiResponse({ status: 200, description: 'List of tenants' })
  public list(@CurrentTenant() tenant: TenantContext) {
    return this.registry.listTenants(tenant);
  }

  @Post()
  @RequirePermissions('tenants.create')
  @ApiOperation({ summary: 'Register a new tenant' })
  @ApiResponse({ status: 201, description: 'Tenant created' })
  @HttpCode(HttpStatus.CREATED)
  public create(
    @Body(zodBody(UpsertTenantSchema)) dto: UpsertTenantDto,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.registry.createTenant(dto, tenant);
  }

  @Patch(':id')
  @RequirePermissions('tenants.edit')
  @ApiOperation({ summary: 'Update a tenant' })
  public update(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(UpsertTenantSchema)) dto: UpsertTenantDto,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.registry.updateTenant(id, dto, tenant);
  }

  @Delete(':id')
  @RequirePermissions('tenants.delete')
  @ApiOperation({ summary: 'Delete a tenant (only if no organizations reference it)' })
  public async remove(
    @Param('id', ParseIntPipe) id: number,
    @CurrentTenant() tenant: TenantContext,
  ) {
    await this.registry.deleteTenant(id, tenant);
    return { success: true };
  }
}
