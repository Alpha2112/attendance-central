import { Module } from '@nestjs/common';
import { PunchesController } from './punches.controller.js';
import { ZktecoAdmsController } from './zkteco-adms.controller.js';
import { PunchesService } from './punches.service.js';
import { ManualSyncService } from './manual-sync.service.js';
import { KafkaModule } from '../kafka/kafka.module.js';
import { RateLimitGuard } from '../common/rate-limit.guard.js';

@Module({
  imports: [KafkaModule],
  controllers: [PunchesController, ZktecoAdmsController],
  providers: [PunchesService, ManualSyncService, RateLimitGuard],
  exports: [PunchesService, ManualSyncService],
})
export class PunchesModule {}
