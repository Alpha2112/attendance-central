import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Inject,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { PlansService, type PlanDto } from './plans.service.js';
import { RequirePermissions, CurrentUser } from '../auth/decorators.js';
import { type AuthUser } from '../auth/auth.types.js';
import { PlanSchema } from './dto/plans.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';

@ApiTags('Subscription Plans')
@ApiBearerAuth()
@Controller(['plans', 'api/v1/plans'])
export class PlansController {
  constructor(@Inject(PlansService) private readonly service: PlansService) {}

  // Any authenticated user may list plans; the service shows only public, active
  // plans to non-platform callers (so tenants can see upgrade options).
  @Get()
  @ApiOperation({ summary: 'List subscription plans' })
  public list(@CurrentUser() user: AuthUser) {
    return this.service.list(user);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a plan' })
  public get(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.get(id, user);
  }

  @Post()
  @RequirePermissions('plans.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Create a plan' })
  public create(@Body(zodBody(PlanSchema)) dto: PlanDto, @CurrentUser() user: AuthUser) {
    return this.service.create(user, dto);
  }

  @Put(':id')
  @RequirePermissions('plans.edit')
  @ApiOperation({ summary: 'Update a plan' })
  public update(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(PlanSchema)) dto: PlanDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('plans.delete')
  @ApiOperation({ summary: 'Delete or archive a plan' })
  public remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.remove(user, id);
  }
}
