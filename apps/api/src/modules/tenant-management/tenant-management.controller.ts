import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  Query,
  Inject,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { TenantManagementService } from './tenant-management.service.js';
import { RequirePermissions, CurrentUser } from '../auth/decorators.js';
import { type AuthUser } from '../auth/auth.types.js';
import {
  type ProvisionTenantDto,
  type VerifyTenantDto,
  type LifecycleDto,
  type BulkTenantDto,
} from './dto/tenant-management.dto.js';
import {
  ProvisionTenantSchema,
  VerifyTenantSchema,
  LifecycleSchema,
  BulkTenantSchema,
  SetVerifiedSchema,
  SubdomainBodySchema,
  DomainBodySchema,
} from './dto/tenant-management.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';

@ApiTags('Tenant Management')
@ApiBearerAuth()
@Controller(['tenant-management', 'api/v1/tenant-management'])
export class TenantManagementController {
  constructor(@Inject(TenantManagementService) private readonly service: TenantManagementService) {}

  @Get('stats')
  @RequirePermissions('tenants.manage')
  @ApiOperation({ summary: 'Tenant management dashboard statistics' })
  public stats(@CurrentUser() user: AuthUser) {
    return this.service.dashboardStats(user);
  }

  @Get()
  @RequirePermissions('tenants.manage')
  @ApiOperation({ summary: 'List tenants (search / filter / sort / paginate)' })
  public list(
    @CurrentUser() user: AuthUser,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('verification') verification?: string,
    @Query('sort') sort?: string,
    @Query('dir') dir?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.service.list(user, {
      search,
      status,
      verification,
      sort,
      dir: dir === 'asc' ? 'asc' : 'desc',
      from,
      to,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Get(':id')
  @RequirePermissions('tenants.manage')
  @ApiOperation({ summary: 'Full tenant detail workspace' })
  public detail(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.getDetail(user, id);
  }

  @Post()
  @RequirePermissions('tenants.provision')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Provision a new tenant (+ admin invite, optional direct verify)' })
  public provision(
    @Body(zodBody(ProvisionTenantSchema)) dto: ProvisionTenantDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.provision(user, dto);
  }

  @Post(':id/verify')
  @RequirePermissions('tenants.verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Directly verify or reject a tenant (audited)' })
  public verify(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(VerifyTenantSchema)) dto: VerifyTenantDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.verify(user, id, dto);
  }

  @Post(':id/activate')
  @RequirePermissions('tenants.suspend')
  @HttpCode(HttpStatus.OK)
  public activate(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(LifecycleSchema)) dto: LifecycleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.setLifecycle(user, id, 'activate', dto?.note);
  }

  @Post(':id/suspend')
  @RequirePermissions('tenants.suspend')
  @HttpCode(HttpStatus.OK)
  public suspend(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(LifecycleSchema)) dto: LifecycleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.setLifecycle(user, id, 'suspend', dto?.note);
  }

  @Post(':id/reactivate')
  @RequirePermissions('tenants.suspend')
  @HttpCode(HttpStatus.OK)
  public reactivate(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(LifecycleSchema)) dto: LifecycleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.setLifecycle(user, id, 'reactivate', dto?.note);
  }

  @Post(':id/archive')
  @RequirePermissions('tenants.suspend')
  @HttpCode(HttpStatus.OK)
  public archive(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(LifecycleSchema)) dto: LifecycleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.setLifecycle(user, id, 'archive', dto?.note);
  }

  @Post(':id/reset-invite')
  @RequirePermissions('tenants.provision')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Re-send the tenant admin's invitation" })
  public resetInvite(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.resetInvite(user, id);
  }

  @Post(':id/verify-admin-email')
  @RequirePermissions('tenants.verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Directly verify the tenant admin's email (super-admin override)" })
  public verifyAdminEmail(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.verifyAdminEmail(user, id);
  }

  @Post(':id/users/:userId/verify-email')
  @RequirePermissions('tenants.verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Verify or un-verify a single user's email (super-admin override)" })
  public setUserEmailVerified(
    @Param('id', ParseIntPipe) id: number,
    @Param('userId', ParseIntPipe) userId: number,
    @Body(zodBody(SetVerifiedSchema)) dto: { verified?: boolean },
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.setUserEmailVerified(user, id, userId, dto?.verified !== false);
  }

  @Post('bulk')
  @RequirePermissions('tenants.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Bulk tenant operation (activate/suspend/archive/verify)' })
  public bulk(@Body(zodBody(BulkTenantSchema)) dto: BulkTenantDto, @CurrentUser() user: AuthUser) {
    return this.service.bulk(user, dto);
  }

  @Get('subdomain/check')
  @RequirePermissions('tenants.manage')
  @ApiOperation({ summary: 'Check whether a subdomain is valid and available' })
  public checkSubdomain(
    @CurrentUser() user: AuthUser,
    @Query('value') value: string,
    @Query('excludeTenantId') excludeTenantId?: string,
  ) {
    return this.service.checkSubdomain(
      user,
      value ?? '',
      excludeTenantId ? Number(excludeTenantId) : undefined,
    );
  }

  @Post(':id/subdomain')
  @RequirePermissions('tenants.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Set or change a tenant's subdomain (super-admin)" })
  public setSubdomain(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(SubdomainBodySchema)) dto: { subdomain?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.setSubdomain(user, id, dto?.subdomain ?? '');
  }

  @Post(':id/custom-domain')
  @RequirePermissions('tenants.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Register a tenant's custom domain (returns DNS TXT record)" })
  public setCustomDomain(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(DomainBodySchema)) dto: { domain?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.setCustomDomain(user, id, dto?.domain ?? '');
  }

  @Post(':id/custom-domain/verify')
  @RequirePermissions('tenants.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check DNS TXT ownership for the custom domain' })
  public verifyCustomDomain(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.verifyCustomDomain(user, id);
  }

  @Post(':id/custom-domain/activate')
  @RequirePermissions('tenants.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Activate a verified custom domain (makes it routable)' })
  public activateCustomDomain(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.activateCustomDomain(user, id);
  }

  @Delete(':id/custom-domain')
  @RequirePermissions('tenants.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Remove a tenant's custom domain" })
  public removeCustomDomain(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.removeCustomDomain(user, id);
  }
}
