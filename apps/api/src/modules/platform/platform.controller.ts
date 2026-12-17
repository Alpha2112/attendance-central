import {
  Controller,
  Get,
  Put,
  Post,
  Param,
  Body,
  Query,
  Req,
  Inject,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { PlatformService } from './platform.service.js';
import { RequirePermissions, CurrentUser, AllowDuringImpersonation } from '../auth/decorators.js';
import { type AuthUser } from '../auth/auth.types.js';
import {
  type AnalyticsQuery,
  type UpdateSettingsDto,
  type StartImpersonationDto,
} from './dto/platform.dto.js';
import {
  UpdateSettingsSchema,
  StartImpersonationSchema,
  AnalyticsQuerySchema,
  AuditQuerySchema,
} from './dto/platform.schema.js';
import { zodBody, zodQuery } from '../common/zod-validation.pipe.js';

/**
 * Super-Admin Platform console (SaaS Phase 6). All routes are platform-only
 * (enforced in the service by scope) and perm-gated. Mutations are audited.
 */
@ApiTags('Platform Administration')
@ApiBearerAuth()
@Controller(['platform', 'api/v1/platform'])
export class PlatformController {
  constructor(@Inject(PlatformService) private readonly service: PlatformService) {}

  @Get('analytics')
  @RequirePermissions('platform.analytics')
  @ApiOperation({ summary: 'Platform-wide revenue, growth and subscription analytics' })
  public analytics(
    @CurrentUser() user: AuthUser,
    @Query(zodQuery(AnalyticsQuerySchema)) q: AnalyticsQuery,
  ) {
    return this.service.analytics(user, q);
  }

  @Get('health')
  @RequirePermissions('platform.health')
  @ApiOperation({ summary: 'Platform-wide system and integration health' })
  public health(@CurrentUser() user: AuthUser) {
    return this.service.health(user);
  }

  @Get('audit')
  @RequirePermissions('platform.audit')
  @ApiOperation({ summary: 'Cross-tenant platform audit log (filtered, paginated)' })
  public audit(
    @CurrentUser() user: AuthUser,
    @Query(zodQuery(AuditQuerySchema)) q: Record<string, unknown>,
  ) {
    return this.service.auditLog(user, q);
  }

  @Get('audit/facets')
  @RequirePermissions('platform.audit')
  @ApiOperation({ summary: 'Distinct values for audit filter dropdowns' })
  public auditFacets(@CurrentUser() user: AuthUser) {
    return this.service.auditFacets(user);
  }

  @Get('settings')
  @RequirePermissions('platform.settings')
  @ApiOperation({ summary: 'Read global platform settings' })
  public getSettings(@CurrentUser() user: AuthUser) {
    return this.service.getSettings(user);
  }

  @Put('settings')
  @RequirePermissions('platform.settings')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update global platform settings' })
  public updateSettings(
    @CurrentUser() user: AuthUser,
    @Body(zodBody(UpdateSettingsSchema)) dto: UpdateSettingsDto,
  ) {
    return this.service.updateSettings(user, dto?.settings ?? {});
  }

  // --- Support impersonation ------------------------------------------------

  @Get('impersonation/status')
  @RequirePermissions('platform.impersonate')
  @AllowDuringImpersonation()
  @ApiOperation({ summary: 'Current impersonation session, if any' })
  public impersonationStatus(@CurrentUser() user: AuthUser) {
    return this.service.status(user);
  }

  @Post('impersonate/:tenantId')
  @RequirePermissions('platform.impersonate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Start a read-only "view as tenant" session' })
  public startImpersonation(
    @Param('tenantId', ParseIntPipe) tenantId: number,
    @Body(zodBody(StartImpersonationSchema)) dto: StartImpersonationDto,
    @CurrentUser() user: AuthUser,
    @Req() req: { ip?: string },
  ) {
    return this.service.startImpersonation(user, tenantId, dto?.reason, req?.ip ?? null);
  }

  @Post('impersonation/stop')
  @RequirePermissions('platform.impersonate')
  @AllowDuringImpersonation()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop the active impersonation session' })
  public stopImpersonation(@CurrentUser() user: AuthUser) {
    return this.service.stopImpersonation(user);
  }
}
