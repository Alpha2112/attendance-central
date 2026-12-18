import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { AppLogger } from '@attendance/logging';
import { LOGGER_TOKEN } from '../logging/logging.module.js';
import { SessionsService, SESSION_RETENTION_DAYS } from './sessions.service.js';
import { SECURITY_NOTICE_RETENTION_DAYS } from './security-notices.js';
import { TrustedDevicesService } from './trusted-devices.js';

/**
 * Daily cleanup of auth_sessions rows that expired more than
 * SESSION_RETENTION_DAYS ago. Expired sessions are already refused at sign-in
 * time; this only keeps the table small. Best effort: a failure is logged and
 * retried on the next run.
 */
@Injectable()
export class SessionCleanupRunner implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private readonly intervalMs = Number(
    process.env['SESSION_CLEANUP_INTERVAL_MS'] ?? 24 * 60 * 60 * 1000,
  );

  constructor(
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(LOGGER_TOKEN) private readonly logger: AppLogger,
    @Inject(TrustedDevicesService) private readonly trusted: TrustedDevicesService,
  ) {}

  public onModuleInit(): void {
    this.first = setTimeout(() => void this.run(), 60_000);
    this.timer = setInterval(() => void this.run(), this.intervalMs);
  }

  public onModuleDestroy(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
    this.first = this.timer = null;
  }

  public async run(): Promise<number> {
    let total = 0;
    try {
      for (let i = 0; i < 20; i++) {
        const n = await this.sessions.purgeExpired();
        total += n;
        if (n < 5000) break;
      }
      if (total) {
        this.logger.info(
          { removed: total, retentionDays: SESSION_RETENTION_DAYS },
          'Expired sign-in sessions cleaned up',
        );
      }
      let notices = 0;
      for (let i = 0; i < 20; i++) {
        const n = await this.sessions.purgeOldNotices();
        notices += n;
        if (n < 5000) break;
      }
      if (notices) {
        this.logger.info(
          { removed: notices, retentionDays: SECURITY_NOTICE_RETENTION_DAYS },
          'Old security notices cleaned up',
        );
      }
      let devices = 0;
      for (let i = 0; i < 20; i++) {
        const n = await this.trusted.purgeOld();
        devices += n;
        if (n < 5000) break;
      }
      if (devices) {
        this.logger.info({ removed: devices }, 'Old remembered devices cleaned up');
      }
    } catch (err) {
      this.logger.warn({ err: (err as Error).message }, 'Session cleanup failed; will retry');
    }
    return total;
  }
}
