import { Injectable, Inject } from '@nestjs/common';
import {
  DatabaseHealthIndicator,
  type DatabaseHealthResult,
  type SchemaHealthResult,
} from '@attendance/database';
import { RedisHealthIndicator, type RedisHealthResult } from '@attendance/redis';
import { KafkaHealthIndicator, type KafkaHealthResult } from '@attendance/kafka';

export interface ReadinessReport {
  status: 'ok' | 'degraded' | 'error';
  timestamp: string;
  uptimeSeconds: number;
  dependencies: {
    database: DatabaseHealthResult;
    redis: RedisHealthResult;
    kafka: KafkaHealthResult;
    /** Database migrated to what this build requires (down → not ready). */
    schema: SchemaHealthResult | { status: 'down'; error: string };
  };
}

export interface LivenessReport {
  status: 'ok';
  timestamp: string;
  uptimeSeconds: number;
}

@Injectable()
export class HealthService {
  constructor(
    @Inject(DatabaseHealthIndicator) private readonly dbHealth: DatabaseHealthIndicator,
    @Inject(RedisHealthIndicator) private readonly redisHealth: RedisHealthIndicator,
    @Inject(KafkaHealthIndicator) private readonly kafkaHealth: KafkaHealthIndicator,
  ) {}

  public getLiveness(): LivenessReport {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    };
  }

  // Upper bound for any single dependency probe. Without this, a dependency that
  // is unreachable (e.g. Kafka retrying admin.connect() with backoff) blocks the
  // whole readiness response, so the dashboard receives nothing and renders every
  // dependency OFFLINE. A bounded probe lets a single outage degrade gracefully:
  // the down dependency shows OFFLINE while the healthy ones still report up.
  private static readonly PROBE_TIMEOUT_MS = 4000;

  private async withTimeout<T extends { status: 'up' | 'down'; error?: string }>(
    probe: Promise<T>,
    label: string,
  ): Promise<T | { status: 'down'; error: string }> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<{ status: 'down'; error: string }>((resolve) => {
      timer = setTimeout(
        () => resolve({ status: 'down', error: `${label} health probe timed out` }),
        HealthService.PROBE_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([probe, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  public async getReadiness(): Promise<ReadinessReport> {
    const [dbResult, redisResult, kafkaResult, schemaResult] = await Promise.all([
      this.withTimeout(this.dbHealth.checkHealth(), 'Database'),
      this.withTimeout(this.redisHealth.checkHealth(), 'Redis'),
      this.withTimeout(this.kafkaHealth.checkHealth(), 'Kafka'),
      this.withTimeout(this.dbHealth.checkSchema(), 'Schema'),
    ]);

    // A schema behind this build means features fail with "Unknown column";
    // report not-ready so a rollout that skipped `migrate:up` never takes traffic.
    const allUp =
      dbResult.status === 'up' &&
      redisResult.status === 'up' &&
      kafkaResult.status === 'up' &&
      schemaResult.status === 'up';

    const someUp =
      dbResult.status === 'up' || redisResult.status === 'up' || kafkaResult.status === 'up';

    let status: 'ok' | 'degraded' | 'error' = 'ok';
    if (!allUp) {
      status = someUp ? 'degraded' : 'error';
    }

    return {
      status,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      dependencies: {
        database: dbResult,
        redis: redisResult,
        kafka: kafkaResult,
        schema: schemaResult,
      },
    };
  }
}
