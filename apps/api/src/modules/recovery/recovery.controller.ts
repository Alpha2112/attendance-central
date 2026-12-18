import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  Inject,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { RecoveryService } from './recovery.service.js';
import { RedeliverDto } from './dto/recovery.dto.js';
import { UseGuards } from '@nestjs/common';
import { RequirePermissions, CurrentUser, CurrentTenant } from '../auth/decorators.js';
import { RedeliverSchema } from './dto/recovery.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { type AuthUser, type TenantContext } from '../auth/auth.types.js';
import { FeatureGuard, RequireFeature } from '../entitlements/feature.guard.js';

@ApiTags('Punch Log Recovery')
@Controller(['recovery', 'api/v1/recovery'])
export class RecoveryController {
  constructor(@Inject(RecoveryService) private readonly recoveryService: RecoveryService) {}

  @Get('stats')
  @RequirePermissions('deliveries.view')
  @ApiOperation({ summary: 'Webhook delivery statistics (delivered/failed/pending/…)' })
  @ApiResponse({ status: 200, description: 'Aggregate delivery stats' })
  public async getStats(
    @CurrentTenant() tenant: TenantContext,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.recoveryService.getStats(from, to, tenant);
  }

  @Get('deliveries')
  @RequirePermissions('deliveries.view')
  @ApiOperation({ summary: 'List per-receiver delivery records (filterable, paginated)' })
  @ApiResponse({ status: 200, description: 'Delivery records' })
  public async listDeliveries(
    @CurrentTenant() tenant: TenantContext,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('integrationId') integrationId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('punchType') punchType?: string,
    @Query('method') method?: string,
    @Query('minAttempts') minAttempts?: string,
    @Query('errorType') errorType?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('cursorId') cursorId?: string,
  ) {
    return this.recoveryService.listDeliveries(
      {
        status,
        search,
        integrationId: integrationId ? Number(integrationId) : undefined,
        from,
        to,
        punchType,
        method,
        minAttempts: minAttempts ? Number(minAttempts) : undefined,
        errorType,
        limit: limit ? Number(limit) : undefined,
        offset: offset ? Number(offset) : undefined,
        cursorId: cursorId ? Number(cursorId) : undefined,
      },
      tenant,
    );
  }

  @Get('deliveries/:eventId')
  @RequirePermissions('deliveries.view')
  @ApiOperation({ summary: 'One event: payload + full delivery attempt history' })
  @ApiResponse({ status: 200, description: 'Delivery detail' })
  public async getDelivery(
    @Param('eventId') eventId: string,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.recoveryService.getDelivery(eventId, tenant);
  }

  @Post('redeliver')
  @RequirePermissions('deliveries.recover')
  @UseGuards(FeatureGuard)
  @RequireFeature('punch_log_recovery')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Manually resend selected punch events to a receiver (idempotent)' })
  @ApiResponse({ status: 200, description: 'Per-event redelivery results' })
  public async redeliver(
    @Body(zodBody(RedeliverSchema)) dto: RedeliverDto,
    @CurrentUser() user: AuthUser,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.recoveryService.redeliver(dto.eventIds, dto.integrationId, user.email, tenant);
  }
}
