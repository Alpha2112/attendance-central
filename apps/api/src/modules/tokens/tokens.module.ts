import { Module, Global } from '@nestjs/common';
import { TokensService } from './tokens.service.js';

/** Global provider for single-use email/reset/invite tokens (Phase 2). */
@Global()
@Module({
  providers: [TokensService],
  exports: [TokensService],
})
export class TokensModule {}
