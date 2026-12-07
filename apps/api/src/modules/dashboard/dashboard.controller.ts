import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { DashboardService } from './dashboard.service.js';
import { RequirePermissions, CurrentUser } from '../auth/decorators.js';
import { type AuthUser } from '../auth/auth.types.js';

@ApiTags('Dashboard')
@ApiBearerAuth()
@Controller(['dashboard', 'api/v1/dashboard'])
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly service: DashboardService) {}

  @Get('summary')
  @RequirePermissions('dashboard.view')
  @ApiOperation({ summary: 'Dashboard summary — tenant usage/plan, or platform aggregate' })
  public summary(@CurrentUser() user: AuthUser) {
    return this.service.summary(user);
  }
}
