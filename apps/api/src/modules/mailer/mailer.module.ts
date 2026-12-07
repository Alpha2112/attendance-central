import { Module, Global } from '@nestjs/common';
import { MailerService } from './mailer.service.js';

/**
 * Global transactional mailer (Phase 2). Provided once so registration and auth
 * can inject it. The logger it depends on comes from the global LoggingModule.
 */
@Global()
@Module({
  providers: [MailerService],
  exports: [MailerService],
})
export class MailerModule {}
