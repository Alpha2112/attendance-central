import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PermissionsGuard } from './permissions.guard.js';
import { ImpersonationReadOnlyGuard } from './impersonation.guard.js';
import { WorkspaceContextGuard } from './workspace-context.guard.js';

/**
 * Registers authentication + authorization globally. JwtAuthGuard runs first
 * (verifies the token, attaches the principal), then PermissionsGuard enforces
 * @RequirePermissions. Order follows provider registration order.
 */
@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // Rebinds the request to the tenant workspace in the host (after auth).
    { provide: APP_GUARD, useClass: WorkspaceContextGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_GUARD, useClass: ImpersonationReadOnlyGuard },
  ],
  exports: [AuthService],
})
export class AuthModule {}
