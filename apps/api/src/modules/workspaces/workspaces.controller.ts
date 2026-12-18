import { Controller, Get, Query, Inject } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { WorkspacesService } from './workspaces.service.js';
import { CurrentTenant, RequirePermissions } from '../auth/decorators.js';
import { type TenantContext } from '../auth/auth.types.js';

/**
 * Global Workspace Switcher — read-only workspace discovery.
 *
 * Gated by `workspaces.switch` (super-admin only); the response is additionally
 * shaped by the caller's scope inside the service (platform admin → all tenants;
 * tenant user → only their own). Switching itself goes through the authorized
 * POST /api/auth/handoff flow, which enforces the same permission.
 */
@ApiTags('Workspaces')
@ApiBearerAuth()
@Controller(['workspaces', 'api/v1/workspaces'])
export class WorkspacesController {
  constructor(@Inject(WorkspacesService) private readonly service: WorkspacesService) {}

  @Get()
  @RequirePermissions('workspaces.switch')
  @ApiOperation({ summary: 'List the workspaces the caller may switch to (+ current)' })
  public list(
    @CurrentTenant() tenant: TenantContext,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.service.list(tenant, {
      search,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }
}
