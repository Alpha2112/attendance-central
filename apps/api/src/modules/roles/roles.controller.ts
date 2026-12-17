import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  HttpCode,
  HttpStatus,
  Inject,
} from '@nestjs/common';
import { CreateRoleSchema, UpdateRoleSchema, SetPermissionsSchema } from './dto/roles.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { RolesService } from './roles.service.js';
import { RequirePermissions, CurrentTenant } from '../auth/decorators.js';
import { type TenantContext } from '../auth/auth.types.js';

@ApiTags('roles')
@ApiBearerAuth()
@Controller(['roles', 'api/v1/roles'])
export class RolesController {
  constructor(@Inject(RolesService) private readonly rolesService: RolesService) {}

  // Permission catalog (for the role editor). Placed before :id to avoid clashing.
  @Get('permissions/catalog')
  @RequirePermissions('permissions.view')
  @ApiOperation({ summary: 'List the permission catalog (tenant-level only for tenants)' })
  public catalog(@CurrentTenant() tenant: TenantContext) {
    return this.rolesService.listPermissions(tenant);
  }

  @Get()
  @RequirePermissions('roles.view')
  public list(@CurrentTenant() tenant: TenantContext) {
    return this.rolesService.list(tenant);
  }

  @Get(':id')
  @RequirePermissions('roles.view')
  public getOne(@Param('id') id: string, @CurrentTenant() tenant: TenantContext) {
    return this.rolesService.getOne(Number(id), tenant);
  }

  @Post()
  @RequirePermissions('roles.create')
  public create(
    @Body(zodBody(CreateRoleSchema))
    dto: { code?: string; name?: string; description?: string | null; permissionIds?: number[] },
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.rolesService.create(dto, tenant);
  }

  @Patch(':id')
  @RequirePermissions('roles.edit')
  public update(
    @Param('id') id: string,
    @Body(zodBody(UpdateRoleSchema)) dto: { name?: string; description?: string | null },
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.rolesService.update(Number(id), dto, tenant);
  }

  @Patch(':id/permissions')
  @RequirePermissions('roles.assign_permissions')
  public setPermissions(
    @Param('id') id: string,
    @Body(zodBody(SetPermissionsSchema))
    dto: { permissionIds?: number[]; confirmSharedImpact?: boolean },
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.rolesService.setPermissions(Number(id), dto?.permissionIds ?? [], tenant, {
      confirmSharedImpact: dto?.confirmSharedImpact === true,
    });
  }

  @Delete(':id')
  @RequirePermissions('roles.delete')
  @HttpCode(HttpStatus.OK)
  public remove(@Param('id') id: string, @CurrentTenant() tenant: TenantContext) {
    return this.rolesService.remove(Number(id), tenant);
  }
}
