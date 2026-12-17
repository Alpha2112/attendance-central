import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
  Inject,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { RegistryService, type UpsertOrganizationDto } from './registry.service.js';
import { RequirePermissions, CurrentTenant } from '../auth/decorators.js';
import { type TenantContext } from '../auth/auth.types.js';
import { UpsertOrganizationSchema } from './dto/registry.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';

@ApiTags('Organizations')
@Controller(['organizations', 'api/v1/organizations'])
export class OrganizationsController {
  constructor(@Inject(RegistryService) private readonly registry: RegistryService) {}

  @Get()
  @RequirePermissions('organizations.view')
  @ApiOperation({ summary: 'List organizations, optionally filtered by tenant' })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Filter to one tenant' })
  @ApiResponse({ status: 200, description: 'List of organizations' })
  public list(@CurrentTenant() tenant: TenantContext, @Query('tenantId') tenantId?: string) {
    const parsed = tenantId !== undefined && tenantId !== '' ? Number(tenantId) : undefined;
    return this.registry.listOrganizations(
      parsed !== undefined && !Number.isNaN(parsed) ? parsed : undefined,
      tenant,
    );
  }

  @Post()
  @RequirePermissions('organizations.create')
  @ApiOperation({ summary: 'Register a new organization' })
  @ApiResponse({ status: 201, description: 'Organization created' })
  @HttpCode(HttpStatus.CREATED)
  public create(
    @Body(zodBody(UpsertOrganizationSchema)) dto: UpsertOrganizationDto,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.registry.createOrganization(dto, tenant);
  }

  @Patch(':id')
  @RequirePermissions('organizations.edit')
  @ApiOperation({ summary: 'Update an organization' })
  public update(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(UpsertOrganizationSchema)) dto: UpsertOrganizationDto,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.registry.updateOrganization(id, dto, tenant);
  }

  @Delete(':id')
  @RequirePermissions('organizations.delete')
  @ApiOperation({ summary: 'Delete an organization' })
  public async remove(
    @Param('id', ParseIntPipe) id: number,
    @CurrentTenant() tenant: TenantContext,
  ) {
    await this.registry.deleteOrganization(id, tenant);
    return { success: true };
  }
}
