import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  HttpCode,
  HttpStatus,
  Inject,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { UsersService } from './users.service.js';
import {
  CreateUserSchema,
  UpdateUserSchema,
  SetUserStatusSchema,
  ResetUserPasswordSchema,
  AssignUserRolesSchema,
} from './dto/users.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { RequirePermissions, CurrentUser, CurrentTenant } from '../auth/decorators.js';
import { type AuthUser, type TenantContext } from '../auth/auth.types.js';

@ApiTags('users')
@ApiBearerAuth()
@Controller(['users', 'api/v1/users'])
export class UsersController {
  constructor(@Inject(UsersService) private readonly usersService: UsersService) {}

  @Get()
  @RequirePermissions('users.view')
  @ApiOperation({ summary: 'List all users' })
  public list(@CurrentTenant() tenant: TenantContext) {
    return this.usersService.list(tenant);
  }

  @Get(':id')
  @RequirePermissions('users.view')
  public getOne(@Param('id') id: string, @CurrentTenant() tenant: TenantContext) {
    return this.usersService.getOne(Number(id), tenant);
  }

  @Post()
  @RequirePermissions('users.create')
  @ApiOperation({ summary: 'Create a user' })
  public create(
    @Body(zodBody(CreateUserSchema))
    dto: {
      email?: string;
      fullName?: string;
      password?: string;
      status?: string;
      roleIds?: number[];
    },
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.usersService.create(dto, tenant);
  }

  @Patch(':id')
  @RequirePermissions('users.edit')
  public update(
    @Param('id') id: string,
    @Body(zodBody(UpdateUserSchema))
    dto: { email?: string; fullName?: string; status?: string; avatarUrl?: string | null },
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.usersService.update(Number(id), dto, tenant);
  }

  @Patch(':id/status')
  @RequirePermissions('users.activate')
  public setStatus(
    @Param('id') id: string,
    @Body(zodBody(SetUserStatusSchema)) dto: { active?: boolean },
    @CurrentUser() actor: AuthUser,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.usersService.setStatus(Number(id), dto?.active !== false, actor.id, tenant);
  }

  @Post(':id/reset-password')
  @RequirePermissions('users.reset_password')
  @HttpCode(HttpStatus.OK)
  public resetPassword(
    @Param('id') id: string,
    @Body(zodBody(ResetUserPasswordSchema)) dto: { newPassword?: string },
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.usersService.resetPassword(Number(id), dto?.newPassword, tenant);
  }

  @Patch(':id/roles')
  @RequirePermissions('users.assign_roles')
  public assignRoles(
    @Param('id') id: string,
    @Body(zodBody(AssignUserRolesSchema)) dto: { roleIds?: number[] },
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.usersService.assignRoles(Number(id), dto?.roleIds ?? [], tenant);
  }

  @Delete(':id')
  @RequirePermissions('users.delete')
  public remove(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.usersService.remove(Number(id), actor.id, tenant);
  }
}
