import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Query,
  Inject,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { PlanRequestsService, type CreateRequestDto } from './plan-requests.service.js';
import { RequirePermissions, CurrentUser } from '../auth/decorators.js';
import { type AuthUser } from '../auth/auth.types.js';
import { CreatePlanRequestSchema, CommentSchema, MessageSchema } from './dto/plans.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';

/**
 * Plan-change requests. Tenant-facing history needs `billing.view`; create/withdraw/
 * respond need `billing.manage` (all own-tenant, service-scoped); platform review/decisions require
 * `subscriptions.manage`. A request never changes the plan — only approval does.
 */
@ApiTags('Plan Requests')
@ApiBearerAuth()
@Controller(['plan-requests', 'api/v1/plan-requests'])
export class PlanRequestsController {
  constructor(@Inject(PlanRequestsService) private readonly service: PlanRequestsService) {}

  // ---- tenant-facing (authenticated; confined to the caller's tenant) ----

  @Post()
  @RequirePermissions('billing.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit a plan-change request for the caller tenant' })
  public create(
    @Body(zodBody(CreatePlanRequestSchema)) dto: CreateRequestDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.create(user, dto);
  }

  @Get('me')
  @RequirePermissions('billing.view')
  @ApiOperation({ summary: "The caller tenant's own plan-request history" })
  public mine(@CurrentUser() user: AuthUser) {
    return this.service.listMine(user);
  }

  @Post(':id/withdraw')
  @RequirePermissions('billing.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Withdraw the caller tenant’s own open request' })
  public withdraw(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.withdraw(user, id);
  }

  @Post(':id/respond')
  @RequirePermissions('billing.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit requested information (MORE_INFO → INFO_SUBMITTED)' })
  public respond(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(MessageSchema)) dto: { message?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.respondInfo(user, id, dto?.message ?? '');
  }

  // ---- platform-admin (subscriptions.manage) ----

  @Get()
  @RequirePermissions('subscriptions.manage')
  @ApiOperation({ summary: 'List plan requests across tenants (filter/search/sort/paginate)' })
  public list(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('sort') sort?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.service.listAll(user, {
      status,
      search,
      sort: sort === 'asc' ? 'asc' : 'desc',
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Post(':id/start-review')
  @RequirePermissions('subscriptions.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark a request as under review' })
  public startReview(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.startReview(user, id);
  }

  @Post(':id/approve')
  @RequirePermissions('subscriptions.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve a plan request (applies the plan)' })
  public approve(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(CommentSchema)) dto: { comment?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.approve(user, id, dto?.comment);
  }

  @Post(':id/reject')
  @RequirePermissions('subscriptions.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject a plan request (does not change the plan)' })
  public reject(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(CommentSchema)) dto: { comment?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.reject(user, id, dto?.comment);
  }

  @Post(':id/request-info')
  @RequirePermissions('subscriptions.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ask the tenant for more information' })
  public requestInfo(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(CommentSchema)) dto: { comment?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.requestInfo(user, id, dto?.comment);
  }
}
