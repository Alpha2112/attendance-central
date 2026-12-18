import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { MfaService } from './mfa.service.js';
import { SessionsService } from './sessions.service.js';
import { SessionCleanupRunner } from './session-cleanup.runner.js';
import { TrustedDevicesService } from './trusted-devices.js';
import { SecurityController } from './security.controller.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PermissionsGuard } from './permissions.guard.js';
import { ImpersonationReadOnlyGuard } from './impersonation.guard.js';
import { WorkspaceContextGuard } from './workspace-context.guard.js';
import { RateLimitGuard } from '../common/rate-limit.guard.js';

/**
 * Registers authentication + authorization globally. JwtAuthGuard runs first
 * (verifies the token, attaches the principal), then PermissionsGuard enforces
 * @RequirePermissions. Order follows provider registration order.
 */
@Module({
  controllers: [AuthController, SecurityController],
  providers: [
    AuthService,
    MfaService,
    SessionsService,
    TrustedDevicesService,
    SessionCleanupRunner,
    // Per-route brute-force limiter for the public auth endpoints (applied via
    // @UseGuards(RateLimitGuard) + @RateLimit on login / handoff-exchange).
    RateLimitGuard,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // Rebinds the request to the tenant workspace in the host (after auth).
    { provide: APP_GUARD, useClass: WorkspaceContextGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_GUARD, useClass: ImpersonationReadOnlyGuard },
  ],
  exports: [AuthService, MfaService, SessionsService, TrustedDevicesService],
})
export class AuthModule {}
