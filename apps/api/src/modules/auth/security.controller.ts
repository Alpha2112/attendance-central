import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthService } from './auth.service.js';
import { MfaService, MFA_POLICIES, type MfaPolicy } from './mfa.service.js';
import { CurrentUser, RequirePermissions } from './decorators.js';
import { type AuthUser } from './auth.types.js';
import { RateLimit, RateLimitGuard } from '../common/rate-limit.guard.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { clientIpOf } from '../../common/proxy-context.js';

interface ReqLike {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}
const ctxOf = (req: ReqLike) => {
  const h = req.headers || {};
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
  return {
    ip: clientIpOf(req),
    userAgent: one(h['user-agent']),
    correlationId: one(h['x-correlation-id']),
  };
};

const Code = z.string().min(1, 'code is required').max(32);
const StartSchema = z.object({ currentCode: Code.optional() }).strict();
const CodeSchema = z.object({ code: Code }).strict();
const DisableSchema = z
  .object({ password: z.string().min(1, 'password is required').max(200), code: Code })
  .strict();
const PolicySchema = z
  .object({ policy: z.enum(MFA_POLICIES as unknown as [MfaPolicy, ...MfaPolicy[]]) })
  .strict();
const ResetSchema = z.object({ reason: z.string().min(5, 'Give a reason').max(300) }).strict();
const PlatformSchema = z.object({ required: z.boolean() }).strict();

/**
 * Two-step sign-in management.
 *
 *   /auth/mfa/*          — the signed-in user's own two-step sign-in
 *   /security/mfa*       — workspace policy (security.view / .edit_policy) +
 *                          member resets (security.reset_mfa)
 *   /security/platform-mfa — platform-admin requirement (platform.settings)
 *
 * Code-checking routes are rate limited per client IP; MfaService adds the
 * per-account lockout, step-up, audit and email notifications.
 */
@ApiTags('security')
@ApiBearerAuth()
@Controller(['', 'api/v1'])
export class SecurityController {
  constructor(
    @Inject(MfaService) private readonly mfa: MfaService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  // ---- My two-step sign-in -------------------------------------------------

  @Get('auth/mfa/status')
  @ApiOperation({ summary: 'My two-step sign-in status' })
  public status(@CurrentUser() me: AuthUser) {
    return this.mfa.status(me);
  }

  @Post('auth/mfa/authenticator/start')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60_000)
  @ApiOperation({ summary: 'Start setting up (or replacing) my authenticator app' })
  public start(
    @CurrentUser() me: AuthUser,
    @Body(zodBody(StartSchema)) dto: { currentCode?: string },
    @Req() req: ReqLike,
  ) {
    return this.mfa.startAuthenticator(me, dto?.currentCode, ctxOf(req));
  }

  @Post('auth/mfa/authenticator/confirm')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60_000)
  @ApiOperation({ summary: 'Confirm my new authenticator; signs out my other sessions' })
  public async confirm(
    @CurrentUser() me: AuthUser,
    @Body(zodBody(CodeSchema)) dto: { code: string },
    @Req() req: ReqLike,
  ) {
    const r = await this.mfa.confirmAuthenticator(me, dto.code, ctxOf(req));
    return {
      recoveryCodes: r.recoveryCodes,
      ...(await this.auth.reissueSession(me, { mfa: true }, ctxOf(req))),
    };
  }

  @Post('auth/mfa/recovery-codes')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60_000)
  @ApiOperation({ summary: 'Generate new recovery codes (the old ones stop working)' })
  public recoveryCodes(
    @CurrentUser() me: AuthUser,
    @Body(zodBody(CodeSchema)) dto: { code: string },
    @Req() req: ReqLike,
  ) {
    return this.mfa.regenerateRecoveryCodes(me, dto.code, ctxOf(req));
  }

  @Post('auth/mfa/disable')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60_000)
  @ApiOperation({ summary: 'Turn off my two-step sign-in (when not required)' })
  public async disable(
    @CurrentUser() me: AuthUser,
    @Body(zodBody(DisableSchema)) dto: { password: string; code: string },
    @Req() req: ReqLike,
  ) {
    await this.mfa.disable(me, dto.password, dto.code, ctxOf(req));
    return this.auth.reissueSession(me, { mfa: false }, ctxOf(req));
  }

  // ---- Workspace policy + members -----------------------------------------

  @Get('security/mfa')
  @RequirePermissions('security.view')
  @ApiOperation({ summary: 'Workspace two-step sign-in policy and who has it set up' })
  public workspace(@CurrentUser() me: AuthUser) {
    return this.mfa.getWorkspaceSecurity(me);
  }

  @Put('security/mfa/policy')
  @RequirePermissions('security.edit_policy')
  @ApiOperation({ summary: 'Set who in the workspace must use two-step sign-in' })
  public setPolicy(
    @CurrentUser() me: AuthUser,
    @Body(zodBody(PolicySchema)) dto: { policy: MfaPolicy },
    @Req() req: ReqLike,
  ) {
    return this.mfa.setWorkspacePolicy(me, dto.policy, ctxOf(req));
  }

  @Post('security/mfa/users/:id/reset')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('security.reset_mfa')
  @ApiOperation({ summary: "Reset a member's two-step sign-in (signs them out everywhere)" })
  public reset(
    @CurrentUser() me: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(ResetSchema)) dto: { reason: string },
    @Req() req: ReqLike,
  ) {
    return this.mfa.resetForUser(me, id, dto.reason, ctxOf(req));
  }

  // ---- Platform administrators ---------------------------------------------

  @Get('security/platform-mfa')
  @RequirePermissions('platform.settings')
  @ApiOperation({ summary: 'Two-step sign-in requirement for platform administrators' })
  public platform(@CurrentUser() me: AuthUser) {
    return this.mfa.getPlatformSecurity(me);
  }

  @Put('security/platform-mfa')
  @RequirePermissions('platform.settings')
  @ApiOperation({ summary: 'Turn the platform-administrator requirement on or off' })
  public setPlatform(
    @CurrentUser() me: AuthUser,
    @Body(zodBody(PlatformSchema)) dto: { required: boolean },
    @Req() req: ReqLike,
  ) {
    return this.mfa.setPlatformRequired(me, dto.required, ctxOf(req));
  }
}
