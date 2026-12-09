import { Module } from '@nestjs/common';
import { PlansController } from './plans.controller.js';
import { SubscriptionsController } from './subscriptions.controller.js';
import { PlanRequestsController } from './plan-requests.controller.js';
import { PlansService } from './plans.service.js';
import { SubscriptionsService } from './subscriptions.service.js';
import { PlanRequestsService } from './plan-requests.service.js';

/**
 * Platform-admin subscription plan management + tenant subscription assignment,
 * plus the tenant plan-request / platform-approval workflow (Phase 3 billing).
 */
@Module({
  controllers: [PlansController, SubscriptionsController, PlanRequestsController],
  providers: [PlansService, SubscriptionsService, PlanRequestsService],
  exports: [PlansService, SubscriptionsService],
})
export class PlansModule {}
