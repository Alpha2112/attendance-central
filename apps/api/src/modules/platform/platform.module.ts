import { Module } from '@nestjs/common';
import { PlatformController } from './platform.controller.js';
import { PlatformService } from './platform.service.js';

/**
 * Super-Admin Platform (SaaS Phase 6) — global oversight: analytics/revenue,
 * cross-tenant audit explorer, system health, platform settings, and read-only
 * support impersonation. Reuses the global DatabaseClient + AuditService.
 */
@Module({
  controllers: [PlatformController],
  providers: [PlatformService],
})
export class PlatformModule {}
