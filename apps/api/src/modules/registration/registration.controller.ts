import { Controller, Get, Post, Body, Inject, HttpCode, HttpStatus, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import {
  RegistrationService,
  type RegisterDto,
  type ProvisionDto,
} from './registration.service.js';
import { Public, RequirePermissions, CurrentTenant } from '../auth/decorators.js';
import { type TenantContext } from '../auth/auth.types.js';
import { RateLimit, RateLimitGuard } from '../common/rate-limit.guard.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import {
  RegisterSchema,
  VerifyEmailSchema,
  ResendVerificationSchema,
  ForgotPasswordSchema,
  ResetPasswordSchema,
  AcceptInviteSchema,
  ProvisionSchema,
} from './dto/registration.schema.js';

@ApiTags('Onboarding')
@Controller(['onboarding', 'api/v1/onboarding'])
export class RegistrationController {
  constructor(@Inject(RegistrationService) private readonly service: RegistrationService) {}

  @Post('register')
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit(5, 60_000) // 5 signups per minute per IP
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Self-serve tenant registration (sends an email verification link)' })
  public register(@Body(zodBody(RegisterSchema)) dto: RegisterDto) {
    return this.service.register(dto);
  }

  @Get('registration-status')
  @Public()
  @ApiOperation({ summary: 'Whether self-serve organization registration is open' })
  public async registrationStatus(): Promise<{ open: boolean }> {
    return { open: await this.service.isRegistrationOpen() };
  }

  @Post('verify-email')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify an email with the token from the verification link' })
  public verifyEmail(@Body(zodBody(VerifyEmailSchema)) dto: { token: string }) {
    return this.service.verifyEmail(dto.token);
  }

  @Post('resend-verification')
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit(3, 60_000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resend the email verification link (generic response)' })
  public resendVerification(@Body(zodBody(ResendVerificationSchema)) dto: { email: string }) {
    return this.service.resendVerification(dto.email);
  }

  @Post('forgot-password')
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit(3, 60_000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request a password reset link (generic, no user enumeration)' })
  public forgotPassword(@Body(zodBody(ForgotPasswordSchema)) dto: { email: string }) {
    return this.service.forgotPassword(dto.email);
  }

  @Post('reset-password')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set a new password using a reset token' })
  public resetPassword(
    @Body(zodBody(ResetPasswordSchema)) dto: { token: string; newPassword: string },
  ) {
    return this.service.resetPassword(dto.token, dto.newPassword);
  }

  @Post('accept-invite')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept an admin invite and set a password' })
  public acceptInvite(
    @Body(zodBody(AcceptInviteSchema)) dto: { token: string; newPassword: string },
  ) {
    return this.service.acceptInvite(dto.token, dto.newPassword);
  }

  @Post('provision')
  @RequirePermissions('tenants.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Platform admin: provision a tenant and invite its admin' })
  public provision(
    @Body(zodBody(ProvisionSchema)) dto: ProvisionDto,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.service.provision(dto, tenant);
  }
}
