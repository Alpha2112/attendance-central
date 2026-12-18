import {
  Controller,
  Post,
  Get,
  Body,
  Req,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { AuthService, type AuthContext, type HandoffTarget } from './auth.service.js';
import { LoginDto, ChangePasswordDto } from './dto/auth.dto.js';
import {
  LoginSchema,
  ChangePasswordSchema,
  HandoffExchangeSchema,
  type HandoffExchangeInput,
  HandoffSchema,
  MfaChallengeSchema,
  type MfaChallengeInput,
  MfaCodeSchema,
  type MfaCodeInput,
} from './dto/auth.schema.js';
import { Public, CurrentUser, AnyWorkspace, AllowDuringImpersonation } from './decorators.js';
import { RateLimit, RateLimitGuard } from '../common/rate-limit.guard.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { clientIpOf } from '../../common/proxy-context.js';
import { type AuthUser } from './auth.types.js';
import { parseTrustTokens } from './trusted-devices.js';

interface ReqLike {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}

function ctxFrom(req: ReqLike): AuthContext {
  const h = req.headers || {};
  return {
    // Verified browser IP from the signed proxy context, else the socket peer.
    // (A client-sent X-Forwarded-For is never trusted.)
    ip: clientIpOf(req),
    userAgent: typeof h['user-agent'] === 'string' ? (h['user-agent'] as string) : null,
    correlationId:
      typeof h['x-correlation-id'] === 'string' ? (h['x-correlation-id'] as string) : null,
    // "Remember this device" secrets (the proxy forwards the HttpOnly cookie).
    deviceTrust: parseTrustTokens(h['x-device-trust']),
  };
}

/**
 * The workspace whose sign-in page was used. Only present when the dashboard
 * proxy's signed context verified (unverified headers are stripped on arrival).
 */
function workspaceFrom(req: ReqLike): Pick<AuthContext, 'workspaceKind' | 'workspaceSubdomain'> {
  const h = req.headers || {};
  const one = (v: string | string[] | undefined) =>
    String((Array.isArray(v) ? v[0] : v) ?? '')
      .trim()
      .toLowerCase();
  const kind = one(h['x-workspace-kind']);
  if (kind === 'admin') return { workspaceKind: 'admin', workspaceSubdomain: null };
  if (kind === 'tenant') {
    return { workspaceKind: 'tenant', workspaceSubdomain: one(h['x-workspace-subdomain']) || null };
  }
  return { workspaceKind: null, workspaceSubdomain: null };
}

@ApiTags('auth')
@Controller(['auth', 'api/v1/auth'])
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60_000) // 10 login attempts per minute per IP (blunts brute force)
  @ApiOperation({ summary: 'Authenticate and receive a JWT' })
  @ApiResponse({ status: 200, description: 'Login succeeded' })
  @ApiResponse({ status: 429, description: 'Too many login attempts' })
  public async login(@Body(zodBody(LoginSchema)) dto: LoginDto, @Req() req: ReqLike) {
    return this.authService.login(
      dto.email,
      dto.password,
      { ...ctxFrom(req), ...workspaceFrom(req) },
      { remember: dto.remember === true },
    );
  }

  // Two-step verification (platform admins). Public: the single-use, 5-minute
  // challenge from /auth/login is the proof the password step passed. Rate
  // limited per IP, and each challenge dies after 5 wrong codes.
  @Public()
  @Post('mfa/enroll/start')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60_000)
  @ApiOperation({ summary: 'Start authenticator setup for a two-step sign-in challenge' })
  public mfaEnrollStart(@Body(zodBody(MfaChallengeSchema)) dto: MfaChallengeInput) {
    return this.authService.mfaEnrollStart(dto.challenge);
  }

  @Public()
  @Post('mfa/enroll/confirm')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60_000)
  @ApiOperation({ summary: 'Confirm authenticator setup with a code; returns recovery codes' })
  public mfaEnrollConfirm(@Body(zodBody(MfaCodeSchema)) dto: MfaCodeInput, @Req() req: ReqLike) {
    return this.authService.mfaEnrollConfirm(dto.challenge, dto.code, ctxFrom(req), {
      remember: dto.remember === true,
    });
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60_000)
  @ApiOperation({ summary: 'Complete a two-step sign-in with an authenticator or recovery code' })
  public mfaVerify(@Body(zodBody(MfaCodeSchema)) dto: MfaCodeInput, @Req() req: ReqLike) {
    return this.authService.mfaVerify(dto.challenge, dto.code, ctxFrom(req), {
      remember: dto.remember === true,
    });
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current authenticated user, roles and permissions' })
  public me(@CurrentUser() user: AuthUser) {
    return user;
  }

  @Post('handoff')
  @AnyWorkspace() // the way out of a workspace the session may not act in
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Issue a cross-subdomain sign-in handoff ticket + destination' })
  public handoff(
    @CurrentUser() user: AuthUser,
    @Body(zodBody(HandoffSchema)) dto?: { target?: HandoffTarget },
  ) {
    // No target → the caller's default destination (login). A target requests a
    // workspace switch and is authorized server-side in issueHandoff.
    return this.authService.issueHandoff(user, dto?.target);
  }

  @Public()
  @Post('handoff/exchange')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(20, 60_000) // 20 ticket exchanges per minute per IP
  @ApiOperation({ summary: 'Exchange a handoff ticket for a session on this host' })
  public async handoffExchange(@Body(zodBody(HandoffExchangeSchema)) dto: HandoffExchangeInput) {
    return this.authService.exchangeHandoff(dto.ticket);
  }

  @Post('logout')
  @AnyWorkspace()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign out: ends this sign-in on the server (this host and every workspace it opened)',
  })
  public async logout(@CurrentUser() user: AuthUser, @Req() req: ReqLike) {
    await this.authService.logout(user, ctxFrom(req));
    return { success: true };
  }

  @Post('logout-all')
  @AnyWorkspace()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign out on all devices: ends every session of the current user' })
  public async logoutAll(@CurrentUser() user: AuthUser, @Req() req: ReqLike) {
    const ended = await this.authService.logoutAll(user, ctxFrom(req));
    return { success: true, ended };
  }

  @Get('sessions')
  @AnyWorkspace()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Your sessions: the live sign-ins of the current user' })
  public async listSessions(@CurrentUser() user: AuthUser) {
    return { data: await this.authService.listSignIns(user) };
  }

  @Get('notices')
  @AnyWorkspace()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Notification bell: your security notices (new-device sign-ins)' })
  public notices(@CurrentUser() user: AuthUser) {
    return this.authService.securityNotices(user);
  }

  @Post('notices/seen')
  @AnyWorkspace()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark your security notices as read' })
  public async noticesSeen(@CurrentUser() user: AuthUser) {
    await this.authService.markSecurityNoticesSeen(user);
    return { success: true };
  }

  // Sliding sessions: the dashboard calls this while the user is active.
  // Allowed while impersonating: it changes no tenant data.
  @Post('refresh')
  @AnyWorkspace()
  @AllowDuringImpersonation()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Renew the current session (idle limit from now, capped at the maximum lifetime)',
  })
  public refresh(@CurrentUser() user: AuthUser) {
    return this.authService.refreshSession(user);
  }

  @Get('trusted-devices')
  @AnyWorkspace()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Your remembered devices (skip the two-step code for 30 days)' })
  public async listTrustedDevices(@CurrentUser() user: AuthUser, @Req() req: ReqLike) {
    return { data: await this.authService.listTrustedDevices(user, ctxFrom(req)) };
  }

  @Post('trusted-devices/forget-all')
  @AnyWorkspace()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Forget all of your remembered devices' })
  public async forgetAllTrustedDevices(@CurrentUser() user: AuthUser, @Req() req: ReqLike) {
    const forgotten = await this.authService.forgetAllTrustedDevices(user, ctxFrom(req));
    return { success: true, forgotten };
  }

  @Post('trusted-devices/:id/forget')
  @AnyWorkspace()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Forget one remembered device (404 when it is not yours)' })
  public async forgetTrustedDevice(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: ReqLike,
  ) {
    const deviceId = /^\d{1,18}$/.test(id) ? Number(id) : NaN;
    if (!Number.isSafeInteger(deviceId) || deviceId <= 0) {
      throw new NotFoundException('Device not found.');
    }
    const ok = await this.authService.forgetTrustedDevice(user, deviceId, ctxFrom(req));
    if (!ok) throw new NotFoundException('Device not found.');
    return { success: true };
  }

  @Post('sessions/others/end')
  @AnyWorkspace()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign out of every other sign-in; this one stays' })
  public async endOtherSessions(@CurrentUser() user: AuthUser, @Req() req: ReqLike) {
    const ended = await this.authService.logoutOthers(user, ctxFrom(req));
    return { success: true, ended };
  }

  @Post('sessions/:id/end')
  @AnyWorkspace()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'End one of your sign-ins (404 when it is not yours or already ended)' })
  public async endSession(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: ReqLike,
  ) {
    const familyId = /^\d{1,18}$/.test(id) ? Number(id) : NaN;
    if (!Number.isSafeInteger(familyId) || familyId <= 0) {
      throw new NotFoundException('Sign-in not found.');
    }
    const ok = await this.authService.endSignIn(user, familyId, ctxFrom(req));
    if (!ok) throw new NotFoundException('Sign-in not found.');
    return { success: true, current: familyId === user.sessionFamilyId };
  }

  @Post('change-password')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60_000) // blunt rapid current-password guessing
  @ApiOperation({ summary: 'Change the current user password' })
  public async changePassword(
    @CurrentUser() user: AuthUser,
    @Body(zodBody(ChangePasswordSchema)) dto: ChangePasswordDto,
    @Req() req: ReqLike,
  ) {
    await this.authService.changePassword(
      user.id,
      dto.currentPassword,
      dto.newPassword,
      ctxFrom(req),
      user.sessionFamilyId ?? null,
    );
    return { success: true };
  }
}
