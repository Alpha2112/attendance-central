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
import { RequirePermissions, CurrentUser } from '../auth/decorators.js';
import { type AuthUser } from '../auth/auth.types.js';

@ApiTags('Punch Log Recovery')
@Controller(['recovery', 'api/v1/recovery'])
export class RecoveryController {
  constructor(@Inject(RecoveryService) private readonly recoveryService: RecoveryService) {}

  @Get('stats')
  @RequirePermissions('deliveries.view')
  @ApiOperation({ summary: 'Webhook delivery statistics (delivered/failed/pending/…)' })
  @ApiResponse({ status: 200, description: 'Aggregate delivery stats' })
  public async getStats(@Query('from') from?: string, @Query('to') to?: string) {
    return this.recoveryService.getStats(from, to);
  }

  @Get('deliveries')
  @RequirePermissions('deliveries.view')
  @ApiOperation({ summary: 'List per-receiver delivery records (filterable, paginated)' })
  @ApiResponse({ status: 200, description: 'Delivery records' })
  public async listDeliveries(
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
  ) {
    return this.recoveryService.listDeliveries({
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
    });
  }

  @Get('deliveries/:eventId')
  @RequirePermissions('deliveries.view')
  @ApiOperation({ summary: 'One event: payload + full delivery attempt history' })
  @ApiResponse({ status: 200, description: 'Delivery detail' })
  public async getDelivery(@Param('eventId') eventId: string) {
    return this.recoveryService.getDelivery(eventId);
  }

  @Post('redeliver')
  @RequirePermissions('deliveries.recover')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Manually resend selected punch events to a receiver (idempotent)' })
  @ApiResponse({ status: 200, description: 'Per-event redelivery results' })
  public async redeliver(@Body() dto: RedeliverDto, @CurrentUser() user: AuthUser) {
    return this.recoveryService.redeliver(dto.eventIds, dto.integrationId, user.email);
  }
}
