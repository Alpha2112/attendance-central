import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import {
  ApiConfigSchema,
  INSECURE_JWT_SECRET_DEFAULT,
  INSECURE_PROXY_SHARED_SECRET_DEFAULT,
  INSECURE_MFA_ENCRYPTION_KEY_DEFAULT,
  INSECURE_DEVICE_CREDENTIALS_KEY_DEFAULT,
  type ApiConfig,
} from './schemas/api.schema.js';
import {
  DatabaseConfigSchema,
  INSECURE_DB_PASSWORD_DEFAULT,
  type DatabaseConfig,
} from './schemas/database.schema.js';
import { RedisConfigSchema, type RedisConfig } from './schemas/redis.schema.js';
import { KafkaConfigSchema, type KafkaConfig } from './schemas/kafka.schema.js';

// Robust monorepo root .env finder
function loadRootEnv(): void {
  let currentDir = process.cwd();
  for (let i = 0; i < 5; i++) {
    const envPath = path.resolve(currentDir, '.env');
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath });
      return;
    }
    const nextDir = path.dirname(currentDir);
    if (nextDir === currentDir) break;
    currentDir = nextDir;
  }
  dotenv.config();
}

loadRootEnv();

export const AppConfigSchema = ApiConfigSchema.merge(DatabaseConfigSchema)
  .merge(RedisConfigSchema)
  .merge(KafkaConfigSchema);

export type AppConfig = z.infer<typeof AppConfigSchema>;

export function loadConfig<T extends z.ZodTypeAny>(
  schema: T,
  source: Record<string, unknown> = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const errorDetails = result.error.errors
      .map((err) => `${err.path.join('.')}: ${err.message}`)
      .join(', ');
    throw new Error(`Configuration validation failed: ${errorDetails}`);
  }
  return result.data;
}

/**
 * Fail CLOSED: refuse to run in production with insecure configuration — a
 * known-insecure default secret (JWT_SECRET / DB_PASSWORD) or a wide-open
 * `CORS_ORIGIN='*'`. For secrets this covers both a missing env var (the schema
 * default is applied, which equals the placeholder) and an explicit placeholder.
 * In non-production the dev defaults are allowed so local setup stays frictionless.
 *
 * NODE_ENV is read from the parsed config when present, else from the raw source /
 * process.env, so this works whether called on the merged or a per-domain config.
 * Only fields present in `cfg` are checked (e.g. the DB config has no CORS_ORIGIN).
 */
export function assertProductionConfig(
  cfg: Record<string, unknown>,
  source: Record<string, unknown> = process.env,
): void {
  const nodeEnv = (cfg.NODE_ENV ?? source.NODE_ENV ?? process.env.NODE_ENV) as string | undefined;
  if (nodeEnv !== 'production') return;

  const issues: string[] = [];
  if ('JWT_SECRET' in cfg && cfg.JWT_SECRET === INSECURE_JWT_SECRET_DEFAULT) {
    issues.push('JWT_SECRET (insecure default)');
  }
  if ('DEVICE_CREDENTIALS_KEY' in cfg) {
    const key = cfg.DEVICE_CREDENTIALS_KEY;
    if (key === INSECURE_DEVICE_CREDENTIALS_KEY_DEFAULT) {
      issues.push('DEVICE_CREDENTIALS_KEY (insecure default)');
    } else if (typeof key !== 'string' || key.length < 32) {
      issues.push('DEVICE_CREDENTIALS_KEY (must be at least 32 characters)');
    }
  }
  for (const [name, insecure] of [
    ['PROXY_SHARED_SECRET', INSECURE_PROXY_SHARED_SECRET_DEFAULT],
    ['MFA_ENCRYPTION_KEY', INSECURE_MFA_ENCRYPTION_KEY_DEFAULT],
  ] as const) {
    if (!(name in cfg)) continue;
    const v = cfg[name];
    if (v === insecure) issues.push(`${name} (insecure default)`);
    else if (typeof v !== 'string' || v.length < 32) {
      issues.push(`${name} (must be at least 32 characters)`);
    }
  }
  // Explicitly switching platform two-step verification off is refused in
  // production (unset is fine: production always enforces it).
  const mfaRaw = String(source.PLATFORM_MFA_REQUIRED ?? '').trim();
  if ('PLATFORM_MFA_REQUIRED' in cfg && /^(0|false|no|off)$/i.test(mfaRaw)) {
    issues.push('PLATFORM_MFA_REQUIRED=false (platform admins must use two-step verification)');
  }
  if ('DB_PASSWORD' in cfg && cfg.DB_PASSWORD === INSECURE_DB_PASSWORD_DEFAULT) {
    issues.push('DB_PASSWORD (insecure default)');
  }
  // CORS_ORIGIN is transformed to a string[] by the schema. A wildcard allows any
  // origin to call the authenticated API — require an explicit allow-list in prod.
  const cors = cfg.CORS_ORIGIN;
  if ('CORS_ORIGIN' in cfg && Array.isArray(cors) && cors.some((o) => o === '*')) {
    issues.push("CORS_ORIGIN='*' (set an explicit allow-list)");
  }

  if (issues.length > 0) {
    throw new Error(
      `Refusing to start in production with insecure configuration: ${issues.join('; ')}. ` +
        `Set each to a strong, explicit value in the environment.`,
    );
  }
}

/** @deprecated Use {@link assertProductionConfig}. Kept for backward compatibility. */
export const assertProductionSecrets = assertProductionConfig;

export function loadAppConfig(source: Record<string, unknown> = process.env): AppConfig {
  const cfg = loadConfig(AppConfigSchema, source);
  assertProductionConfig(cfg, source);
  return cfg;
}

export function loadApiConfig(source: Record<string, unknown> = process.env): ApiConfig {
  const cfg = loadConfig(ApiConfigSchema, source);
  assertProductionConfig(cfg, source);
  return cfg;
}

export function loadDatabaseConfig(source: Record<string, unknown> = process.env): DatabaseConfig {
  const cfg = loadConfig(DatabaseConfigSchema, source);
  assertProductionConfig(cfg, source);
  return cfg;
}

export function loadRedisConfig(source: Record<string, unknown> = process.env): RedisConfig {
  return loadConfig(RedisConfigSchema, source);
}

export function loadKafkaConfig(source: Record<string, unknown> = process.env): KafkaConfig {
  return loadConfig(KafkaConfigSchema, source);
}
