import { Module } from '@nestjs/common';
import { SubdomainService } from './subdomain.service.js';
import { TenantHostResolver } from './tenant-host-resolver.js';
import { WorkspaceController } from './workspace.controller.js';

/**
 * Tenant Workspaces Phase A/B — subdomain identity + host resolution + a public
 * workspace-resolution endpoint. Exported for reuse by provisioning
 * (registration), the super-admin domain console (tenant-management), and
 * host-based routing.
 */
@Module({
  controllers: [WorkspaceController],
  providers: [SubdomainService, TenantHostResolver],
  exports: [SubdomainService, TenantHostResolver],
})
export class SubdomainModule {}
