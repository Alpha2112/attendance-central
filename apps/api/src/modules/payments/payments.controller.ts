import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Req,
  Inject,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { PaymentsService, type InitiatePaymentDto } from './payments.service.js';
import { InitiatePaymentSchema, ConfirmPaymentSchema } from './dto/payments.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { Public, CurrentUser, RequirePermissions } from '../auth/decorators.js';
import { type AuthUser } from '../auth/auth.types.js';

@ApiTags('Billing & Payments')
@ApiBearerAuth()
@Controller(['payments', 'api/v1/payments'])
export class PaymentsController {
  constructor(@Inject(PaymentsService) private readonly service: PaymentsService) {}

  @Get('providers')
  @RequirePermissions('billing.view')
  @ApiOperation({ summary: 'Available payment methods' })
  public providers() {
    return this.service.listProviders();
  }

  @Post('initiate')
  @RequirePermissions('billing.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Start a checkout for the caller tenant' })
  public initiate(
    @Body(zodBody(InitiatePaymentSchema)) dto: InitiatePaymentDto,
    @CurrentUser() user: AuthUser,
    @Req() req: { headers?: Record<string, string | string[] | undefined> },
  ) {
    // The dashboard proxy forwards the browser's origin so the simulated checkout
    // stays on the user's workspace host (keeping their session cookie).
    const raw = req.headers?.['x-dashboard-origin'];
    const origin = typeof raw === 'string' ? raw : undefined;
    return this.service.initiate(user, dto, origin);
  }

  @Get('me')
  @RequirePermissions('billing.view')
  @ApiOperation({ summary: "The caller tenant's billing history (payments + invoices)" })
  public me(@CurrentUser() user: AuthUser) {
    return this.service.myHistory(user);
  }

  @Get('tenant/:tenantId')
  @ApiOperation({ summary: "A tenant's billing history (platform)" })
  public tenantHistory(
    @Param('tenantId', ParseIntPipe) tenantId: number,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.tenantHistory(user, tenantId);
  }

  @Get(':txRef/status')
  @RequirePermissions('billing.view')
  @ApiOperation({ summary: 'Poll a payment status' })
  public status(@Param('txRef') txRef: string, @CurrentUser() user: AuthUser) {
    return this.service.status(user, txRef);
  }

  @Post(':txRef/confirm')
  @RequirePermissions('billing.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Complete a SIMULATED payment (success|fail)' })
  public confirm(
    @Param('txRef') txRef: string,
    @Body(zodBody(ConfirmPaymentSchema)) dto: { outcome?: 'success' | 'fail' },
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.confirmSimulated(user, txRef, dto?.outcome === 'fail' ? 'fail' : 'success');
  }

  @Post('webhook/:provider')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Payment provider webhook (real gateways; no-op while simulated)' })
  public webhook(@Param('provider') provider: string, @Body() body: unknown) {
    return this.service.handleWebhook(provider, {}, JSON.stringify(body ?? {}));
  }
}
