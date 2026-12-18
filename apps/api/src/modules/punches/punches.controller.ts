import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  Query,
  Inject,
  HttpCode,
  HttpStatus,
  ParseIntPipe,
  UseGuards,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { ApiTags, ApiOperation, ApiResponse, ApiParam } from '@nestjs/swagger';
import { PunchesService, type PunchLogItem } from './punches.service.js';
import { ManualSyncService } from './manual-sync.service.js';
import { PunchQueryDto, IngestPunchDto } from './dto/punch-query.dto.js';
import { ManualSyncFetchDto, ManualSyncCommitDto } from './dto/manual-sync.dto.js';
import { RequirePermissions, Public, CurrentUser, CurrentTenant } from '../auth/decorators.js';
import {
  ManualSyncFetchSchema,
  ManualSyncCommitSchema,
  IngestPunchSchema,
  PunchQuerySchema,
  PurgePunchesSchema,
} from './dto/punches.schema.js';
import { zodBody, zodQuery } from '../common/zod-validation.pipe.js';
import { RateLimit, RateLimitGuard } from '../common/rate-limit.guard.js';
import { type AuthUser, type TenantContext } from '../auth/auth.types.js';
import { FeatureGuard, RequireFeature } from '../entitlements/feature.guard.js';

@ApiTags('Attendance & Punch Logs')
@Controller(['punches', 'api/v1/punches'])
export class PunchesController {
  constructor(
    @Inject(PunchesService) private readonly punchesService: PunchesService,
    @Inject(ManualSyncService) private readonly manualSyncService: ManualSyncService,
  ) {}

  @Get()
  @RequirePermissions('punches.view')
  @ApiOperation({ summary: 'Get historical attendance punch logs with keyset pagination' })
  @ApiResponse({ status: 200, description: 'Paginated attendance punch logs' })
  public async getHistoricalLogs(
    @Query(zodQuery(PunchQuerySchema)) query: PunchQueryDto,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<{
    items: PunchLogItem[];
    total: number;
    nextCursor?: { punchTimeUtc: string; id: number };
  }> {
    return this.punchesService.getHistoricalLogs(query, tenant);
  }

  // Server-side CSV export: gated by the `export` plan feature (FeatureGuard
  // also blocks an expired plan; platform overrides are audited), tenant-scoped
  // and filtered exactly like the list.
  @Get('export')
  @RequirePermissions('punches.export')
  @UseGuards(FeatureGuard)
  @RequireFeature('export')
  @ApiOperation({ summary: 'Export punch logs matching the filters as CSV' })
  @ApiResponse({ status: 200, description: 'text/csv attachment (newest first, capped)' })
  public async exportCsv(
    @Query(zodQuery(PunchQuerySchema)) query: PunchQueryDto,
    @CurrentTenant() tenant: TenantContext,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<string> {
    const out = await this.punchesService.exportCsv(query, tenant);
    const stamp = new Date().toISOString().slice(0, 10);
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="attendance_logs_${stamp}.csv"`);
    reply.header('X-Export-Rows', String(out.rows));
    reply.header('X-Export-Truncated', out.truncated ? '1' : '0');
    return out.csv;
  }

  @Get('live')
  @RequirePermissions('punches.view')
  @ApiOperation({ summary: 'Get recent real-time normalized punch stream' })
  @ApiResponse({ status: 200, description: 'Recent normalized punch events' })
  public async getLiveFeed(
    @CurrentTenant() tenant: TenantContext,
    @Query('limit') limit?: number,
  ): Promise<PunchLogItem[]> {
    return this.punchesService.getLiveFeed(limit ? Number(limit) : 25, tenant);
  }

  // Read-only health of one terminal's punch collection (push + pull cadence).
  // Device-scoped, so it rides `devices.view`; a foreign tenant's device is a 404.
  @Get('collection/:deviceId')
  @RequirePermissions('devices.view')
  @ApiOperation({ summary: "How one terminal's punches are collected right now (push / pull)" })
  @ApiParam({ name: 'deviceId', description: 'Device ID' })
  @ApiResponse({ status: 200, description: 'Push health, pull cadence and last-24h sources' })
  @ApiResponse({ status: 404, description: 'Device not found in your workspace' })
  public async getCollectionStatus(
    @Param('deviceId', ParseIntPipe) deviceId: number,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.punchesService.getCollectionStatus(deviceId, tenant);
  }

  // On-demand terminal pulls are a manual-sync capability: tenant-scoped (only
  // the caller's own terminals) and gated by the `manual_sync` entitlement, which
  // also blocks them on an expired subscription.
  @Post('sync')
  @RequirePermissions('punches.sync')
  @UseGuards(FeatureGuard)
  @RequireFeature('manual_sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Sync the caller tenant's registered pull-based (Hikvision) terminals" })
  @ApiResponse({ status: 200, description: 'Aggregate sync summary across pull terminals' })
  public async syncAllPullDevices(@CurrentTenant() tenant: TenantContext) {
    return this.punchesService.syncAllPullDevices(tenant);
  }

  @Post('sync/fetch')
  @RequirePermissions('punches.manual_sync')
  @UseGuards(FeatureGuard)
  @RequireFeature('manual_sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Manual sync — FETCH punch candidates from a terminal for a date range (no write)',
  })
  @ApiResponse({ status: 200, description: 'Normalized, validated candidates (nothing persisted)' })
  public async manualFetch(
    @Body(zodBody(ManualSyncFetchSchema)) dto: ManualSyncFetchDto,
    @CurrentUser() user: AuthUser,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.manualSyncService.fetch(dto.deviceId, dto.from, dto.to, user.email, tenant);
  }

  @Post('sync/commit')
  @RequirePermissions('punches.manual_sync')
  @UseGuards(FeatureGuard)
  @RequireFeature('manual_sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Manual sync — COMMIT selected candidates as MANUAL attendance rows' })
  @ApiResponse({ status: 200, description: 'Idempotent commit summary + per-row results' })
  public async manualCommit(
    @Body(zodBody(ManualSyncCommitSchema)) dto: ManualSyncCommitDto,
    @CurrentUser() user: AuthUser,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.manualSyncService.commit(dto.jobId, dto.rows, user.email, tenant);
  }

  @Get('sync/jobs')
  @RequirePermissions('punches.manual_sync')
  @ApiOperation({ summary: 'List manual synchronization jobs (audit/history)' })
  @ApiResponse({ status: 200, description: 'Manual sync job history, newest first' })
  public async listSyncJobs(
    @CurrentTenant() tenant: TenantContext,
    @Query('deviceId') deviceId?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    return this.manualSyncService.listJobs(
      {
        deviceId: deviceId ? Number(deviceId) : undefined,
        status: status || undefined,
        limit: limit ? Number(limit) : undefined,
      },
      tenant,
    );
  }

  @Post('sync/:deviceId')
  @RequirePermissions('punches.sync')
  @UseGuards(FeatureGuard)
  @RequireFeature('manual_sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sync real hardware events from one of your terminals' })
  @ApiParam({ name: 'deviceId', description: 'Device ID or Device Code' })
  @ApiResponse({ status: 200, description: 'Sync summary from hardware terminal' })
  @ApiResponse({ status: 404, description: 'Device not found in your workspace' })
  public async syncFromDevice(
    @Param('deviceId') deviceId: string,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.punchesService.syncFromDevice(deviceId, tenant);
  }

  @Post('simulate')
  @RequirePermissions('punches.simulate')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Simulate/Ingest a punch event for test validation' })
  @ApiResponse({ status: 201, description: 'Created normalized punch log' })
  public async simulatePunch(
    @Body(zodBody(IngestPunchSchema)) dto: IngestPunchDto,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<PunchLogItem> {
    return this.punchesService.ingestSimulatedPunch(dto, tenant);
  }

  // Per-terminal push receiver: unauthenticated by JWT, authenticated by the
  // terminal's secret URL token, which also decides the tenant/organization.
  @Post('push/hikvision/:token')
  @Public()
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  // Generous per-IP cap tolerates real device bursts while blunting a flood of
  // junk/DoS events (4/sec per source).
  @RateLimit(240, 60_000)
  @ApiOperation({ summary: "Hikvision push receiver — the terminal's own push URL" })
  @ApiResponse({ status: 200, description: 'Acknowledged push event' })
  @ApiResponse({ status: 404, description: 'Unknown or revoked push URL' })
  @ApiResponse({ status: 429, description: 'Too many push events' })
  public async handleHikvisionPush(@Param('token') token: string, @Body() payload: unknown) {
    return this.punchesService.handleHikvisionPushForToken(token, payload);
  }

  // Retired shared URL: it attributed every event to one organization.
  @Post('push/hikvision')
  @Public()
  @HttpCode(HttpStatus.GONE)
  @UseGuards(RateLimitGuard)
  @RateLimit(240, 60_000)
  @ApiOperation({
    summary: 'RETIRED shared push URL — use the per-terminal URL',
    deprecated: true,
  })
  @ApiResponse({ status: 410, description: 'Retired' })
  public async handleLegacyHikvisionPush() {
    return this.punchesService.handleLegacyHikvisionPush();
  }

  @Post('purge')
  @RequirePermissions('punches.purge')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Purge the current workspace's punch logs (requires confirm)" })
  @ApiResponse({ status: 200, description: 'Purged workspace logs (counts returned)' })
  @ApiResponse({ status: 403, description: 'Expired plan, or no workspace (platform-wide)' })
  public async purgeLogs(
    @Body(zodBody(PurgePunchesSchema)) dto: { confirm?: boolean },
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.punchesService.purgeLogs(tenant, { confirm: dto?.confirm === true });
  }

  @Delete(':id')
  @RequirePermissions('punches.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a single punch log record' })
  @ApiResponse({ status: 200, description: 'Deleted punch log' })
  @ApiResponse({ status: 404, description: 'Not found in your workspace' })
  public async deletePunch(
    @Param('id', ParseIntPipe) id: number,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.punchesService.deletePunchLog(id, tenant);
  }

  @Post(':id/reemit')
  @RequirePermissions('punches.sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'DEPRECATED — re-publish to Kafka (no consumer; use POST /recovery/redeliver)',
    deprecated: true,
  })
  @ApiResponse({ status: 200, description: 'Re-emitted event to Kafka' })
  public async reemitPunch(
    @Param('id', ParseIntPipe) id: number,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.punchesService.reemitToKafka(id, tenant);
  }
}
