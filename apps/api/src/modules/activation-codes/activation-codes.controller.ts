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
import { ActivationCodesService, type GenerateCodeDto } from './activation-codes.service.js';
import { RequirePermissions, CurrentUser } from '../auth/decorators.js';
import { GenerateCodeSchema, RedeemCodeSchema } from './dto/activation-codes.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { type AuthUser } from '../auth/auth.types.js';

@ApiTags('Activation Codes')
@ApiBearerAuth()
@Controller(['activation-codes', 'api/v1/activation-codes'])
export class ActivationCodesController {
  constructor(@Inject(ActivationCodesService) private readonly service: ActivationCodesService) {}

  @Post()
  @RequirePermissions('tenants.provision')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate a per-tenant activation code (emails the tenant admin)' })
  public generate(
    @Body(zodBody(GenerateCodeSchema)) dto: GenerateCodeDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.generate(user, dto);
  }

  @Post('redeem')
  @RequirePermissions('billing.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Redeem an activation code for the caller's tenant" })
  public redeem(
    @Body(zodBody(RedeemCodeSchema)) dto: { code?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.redeem(user, dto?.code ?? '');
  }

  @Get('me')
  @RequirePermissions('billing.view')
  @ApiOperation({ summary: "The caller tenant's own activation history (masked reference)" })
  public mine(@CurrentUser() user: AuthUser) {
    return this.service.listMine(user);
  }

  @Get('tenant/:tenantId')
  @RequirePermissions('tenants.manage')
  @ApiOperation({ summary: "A tenant's activation codes (platform)" })
  public list(@Param('tenantId', ParseIntPipe) tenantId: number, @CurrentUser() user: AuthUser) {
    return this.service.list(user, tenantId);
  }

  @Post(':id/revoke')
  @RequirePermissions('tenants.provision')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke an unused activation code' })
  public revoke(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.revoke(user, id);
  }
}
