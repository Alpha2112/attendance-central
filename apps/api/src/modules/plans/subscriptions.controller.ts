import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Inject,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { SubscriptionsService, type AssignDto } from './subscriptions.service.js';
import { RequirePermissions, CurrentUser } from '../auth/decorators.js';
import { type AuthUser } from '../auth/auth.types.js';
import { AssignSubscriptionSchema, ExtendSubscriptionSchema } from './dto/plans.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';

@ApiTags('Subscriptions')
@ApiBearerAuth()
@Controller(['subscriptions', 'api/v1/subscriptions'])
export class SubscriptionsController {
  constructor(@Inject(SubscriptionsService) private readonly service: SubscriptionsService) {}

  // Tenant-facing: the caller's own plan, usage and warnings (any authenticated user).
  @Get('me')
  @ApiOperation({ summary: "The caller tenant's own subscription, usage and warnings" })
  public me(@CurrentUser() user: AuthUser) {
    return this.service.myEntitlements(user);
  }

  @Get('tenant/:tenantId')
  @RequirePermissions('subscriptions.manage')
  @ApiOperation({ summary: "A tenant's subscription + entitlements + usage (platform)" })
  public forTenant(
    @Param('tenantId', ParseIntPipe) tenantId: number,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.getForTenant(user, tenantId);
  }

  @Post('tenant/:tenantId')
  @RequirePermissions('subscriptions.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assign or change a tenant plan' })
  public assign(
    @Param('tenantId', ParseIntPipe) tenantId: number,
    @Body(zodBody(AssignSubscriptionSchema)) dto: AssignDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.assign(user, tenantId, dto);
  }

  @Post('tenant/:tenantId/extend')
  @RequirePermissions('subscriptions.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Extend a tenant subscription by N days' })
  public extend(
    @Param('tenantId', ParseIntPipe) tenantId: number,
    @Body(zodBody(ExtendSubscriptionSchema)) dto: { days?: number },
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.extend(user, tenantId, dto?.days ?? 30);
  }

  @Post('tenant/:tenantId/cancel')
  @RequirePermissions('subscriptions.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel a tenant subscription (keeps access until period end)' })
  public cancel(@Param('tenantId', ParseIntPipe) tenantId: number, @CurrentUser() user: AuthUser) {
    return this.service.cancel(user, tenantId);
  }
}
