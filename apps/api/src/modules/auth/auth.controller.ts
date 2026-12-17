import {
  Controller,
  Post,
  Get,
  Body,
  Req,
  HttpCode,
  HttpStatus,
  Inject,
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
import { Public, CurrentUser, AnyWorkspace } from './decorators.js';
import { RateLimit, RateLimitGuard } from '../common/rate-limit.guard.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { clientIpOf } from '../../common/proxy-context.js';
import { type AuthUser } from './auth.types.js';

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
    return this.authService.login(dto.email, dto.password, {
      ...ctxFrom(req),
      ...workspaceFrom(req),
    });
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
    return this.authService.mfaEnrollConfirm(dto.challenge, dto.code, ctxFrom(req));
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60_000)
  @ApiOperation({ summary: 'Complete a two-step sign-in with an authenticator or recovery code' })
  public mfaVerify(@Body(zodBody(MfaCodeSchema)) dto: MfaCodeInput, @Req() req: ReqLike) {
    return this.authService.mfaVerify(dto.challenge, dto.code, ctxFrom(req));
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
  @ApiOperation({ summary: 'Record sign-out for the current user' })
  public logout(@CurrentUser() user: AuthUser, @Req() req: ReqLike) {
    this.authService.logout(user, ctxFrom(req));
    return { success: true };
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
    );
    return { success: true };
  }
}
