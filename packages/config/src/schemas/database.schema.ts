import { z } from 'zod';

/**
 * Known-insecure dev default for DB_PASSWORD. The app refuses to boot in
 * production with this value (see `assertProductionSecrets` in env-loader).
 */
export const INSECURE_DB_PASSWORD_DEFAULT = 'attendance_pass';

export const DatabaseConfigSchema = z.object({
  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().positive().default(3307),
  DB_USERNAME: z.string().default('attendance_user'),
  DB_PASSWORD: z.string().default(INSECURE_DB_PASSWORD_DEFAULT),
  DB_DATABASE: z.string().default('attendance_db'),
  DB_CONNECTION_LIMIT: z.coerce.number().int().positive().default(20),
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  // Max connection-acquire requests allowed to queue once the pool is exhausted
  // (DB-4). 0 = unlimited (mysql2 default). A positive bound makes the pool
  // fail-fast under saturation instead of queueing unboundedly (memory growth +
  // latency pile-up). 200 is generous headroom over the connection limit while
  // still capping a runaway queue; raise it only if you see spurious pool errors.
  DB_QUEUE_LIMIT: z.coerce.number().int().min(0).default(200),
});

export type DatabaseConfig = z.infer<typeof DatabaseConfigSchema>;
