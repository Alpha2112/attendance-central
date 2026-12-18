import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  ParseIntPipe,
  Inject,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { IntegrationsService } from './integrations.service.js';
import { CreateIntegrationDto } from './dto/create-integration.dto.js';
import { UpdateIntegrationDto } from './dto/update-integration.dto.js';
import {
  CreateIntegrationSchema,
  UpdateIntegrationSchema,
  AdvanceSetupSchema,
  TestReachabilitySchema,
} from './dto/integration.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { UseGuards } from '@nestjs/common';
import { TestReachabilityDto } from './dto/test-reachability.dto.js';
import { RequirePermissions, CurrentTenant } from '../auth/decorators.js';
import { type TenantContext } from '../auth/auth.types.js';
import { FeatureGuard, RequireFeature } from '../entitlements/feature.guard.js';

@ApiTags('Outbound Integrations')
@Controller(['integrations', 'api/v1/integrations'])
export class IntegrationsController {
  constructor(@Inject(IntegrationsService) private readonly service: IntegrationsService) {}

  @Get()
  @RequirePermissions('integrations.view')
  @ApiOperation({ summary: 'List registered webhook subscriptions with delivery stats' })
  list(@CurrentTenant() tenant: TenantContext) {
    return this.service.list(tenant);
  }

  @Get('stats')
  @RequirePermissions('integrations.view')
  @ApiOperation({ summary: 'Outbox + delivery KPIs' })
  stats(@CurrentTenant() tenant: TenantContext) {
    return this.service.stats(tenant);
  }

  @Get(':id')
  @RequirePermissions('integrations.view')
  @ApiOperation({ summary: 'Integration detail incl. signing key, example body, and headers' })
  detail(@Param('id', ParseIntPipe) id: number, @CurrentTenant() tenant: TenantContext) {
    return this.service.getDetail(id, tenant);
  }

  @Post()
  @RequirePermissions('integrations.create')
  @UseGuards(FeatureGuard)
  @RequireFeature('webhooks')
  @ApiOperation({ summary: 'Register a new webhook subscription' })
  create(
    @Body(zodBody(CreateIntegrationSchema)) dto: CreateIntegrationDto,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.service.create(dto, tenant);
  }

  @Put(':id')
  @RequirePermissions('integrations.edit')
  @ApiOperation({ summary: 'Update a webhook subscription (endpoint, signing, filters, status)' })
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(UpdateIntegrationSchema)) dto: UpdateIntegrationDto,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.service.update(id, dto, tenant);
  }

  @Post(':id/test')
  @RequirePermissions('integrations.test')
  @ApiOperation({ summary: 'Send a signed test webhook and record the delivery attempt' })
  test(@Param('id', ParseIntPipe) id: number, @CurrentTenant() tenant: TenantContext) {
    return this.service.testDispatch(id, tenant);
  }

  @Post(':id/setup')
  @RequirePermissions('integrations.edit')
  @ApiOperation({ summary: 'Advance the guided-setup lifecycle state (wizard progress)' })
  advanceSetup(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(AdvanceSetupSchema)) dto: { to?: string },
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.service.advanceSetup(id, dto?.to ?? '', tenant);
  }

  @Post(':id/rotate-key')
  @RequirePermissions('integrations.edit')
  @ApiOperation({
    summary: 'Rotate signing credentials (pauses delivery; requires re-registration)',
  })
  rotateKey(@Param('id', ParseIntPipe) id: number, @CurrentTenant() tenant: TenantContext) {
    return this.service.rotateKey(id, tenant);
  }

  @Post('test-reachability')
  @RequirePermissions('integrations.test')
  @ApiOperation({
    summary: 'Signed test dispatch to a URL before saving (records nothing)',
  })
  testReachability(
    @Body(zodBody(TestReachabilitySchema)) dto: TestReachabilityDto,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.service.testReachability(
      dto.endpointUrl,
      dto.authType,
      dto.integrationId,
      dto.timeoutMs,
      tenant,
    );
  }

  @Delete(':id')
  @RequirePermissions('integrations.delete')
  @ApiOperation({ summary: 'Remove a webhook subscription' })
  remove(@Param('id', ParseIntPipe) id: number, @CurrentTenant() tenant: TenantContext) {
    return this.service.remove(id, tenant);
  }
}
