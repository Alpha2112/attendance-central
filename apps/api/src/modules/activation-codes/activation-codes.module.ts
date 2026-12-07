import { Module } from '@nestjs/common';
import { ActivationCodesController } from './activation-codes.controller.js';
import { ActivationCodesService } from './activation-codes.service.js';

/** Admin-issued per-tenant activation codes (Phase 5). */
@Module({
  controllers: [ActivationCodesController],
  providers: [ActivationCodesService],
})
export class ActivationCodesModule {}
