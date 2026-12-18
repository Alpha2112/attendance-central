import { z } from 'zod';

/**
 * Known-insecure dev default for JWT_SECRET. The app refuses to boot in
 * production with this value (see `assertProductionSecrets` in env-loader).
 * It remains the default only for non-production developer convenience.
 */
export const INSECURE_JWT_SECRET_DEFAULT = 'dev-insecure-change-me-attendance-jwt-secret';

/**
 * Known-insecure dev default for DEVICE_CREDENTIALS_KEY (encrypts terminal
 * passwords at rest). Refused in production, like INSECURE_JWT_SECRET_DEFAULT.
 */
export const INSECURE_DEVICE_CREDENTIALS_KEY_DEFAULT =
  'dev-insecure-change-me-attendance-device-credentials-key';

/**
 * Known-insecure dev default for PROXY_SHARED_SECRET (signs the workspace /
 * client-IP context the dashboard proxy forwards). Refused in production.
 */
export const INSECURE_PROXY_SHARED_SECRET_DEFAULT =
  'dev-insecure-change-me-attendance-proxy-shared-secret';

/**
 * Known-insecure dev default for MFA_ENCRYPTION_KEY (encrypts two-step
 * verification secrets at rest). Refused in production.
 */
export const INSECURE_MFA_ENCRYPTION_KEY_DEFAULT =
  'dev-insecure-change-me-attendance-mfa-encryption-key';

const booleanFlag = (dflt: boolean) =>
  z
    .union([z.boolean(), z.string()])
    .default(dflt)
    .transform((v) => (typeof v === 'boolean' ? v : !/^(0|false|no|off)$/i.test(v.trim())));

export const ApiConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SERVICE_NAME: z.string().default('attendance-api'),
  SERVICE_VERSION: z.string().default('1.0.0'),
  CORS_ORIGIN: z
    .string()
    .default('*')
    .transform((val) => val.split(',').map((s) => s.trim())),
  API_GLOBAL_PREFIX: z.string().default('api/v1'),
  // Auth / RBAC — JWT signing. REQUIRED in production (fails closed; see env-loader).
  JWT_SECRET: z.string().default(INSECURE_JWT_SECRET_DEFAULT),
  // Deprecated: no longer used. Sessions now slide (see the two settings below).
  JWT_EXPIRES_IN_SECONDS: z.coerce.number().int().positive().default(43200),
  // Sliding sessions: signed out after this long with no activity in the
  // dashboard (each token lives this long; activity renews it via /auth/refresh)…
  SESSION_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().min(60).default(1800), // 30 min
  // …and never longer than this after the sign-in, however active.
  SESSION_MAX_LIFETIME_SECONDS: z.coerce.number().int().min(300).default(604800), // 7 days
  // Terminal (device) passwords are AES-256-GCM encrypted at rest with a key
  // derived from this. REQUIRED in production (fails closed; see env-loader).
  // Changing it makes stored terminal passwords unreadable until re-entered.
  DEVICE_CREDENTIALS_KEY: z.string().default(INSECURE_DEVICE_CREDENTIALS_KEY_DEFAULT),
  // Shared with the dashboard server: its /api proxy signs the workspace and
  // client-IP headers with it, and the API ignores any it cannot verify.
  // REQUIRED in production (fails closed; see env-loader).
  PROXY_SHARED_SECRET: z.string().default(INSECURE_PROXY_SHARED_SECRET_DEFAULT),
  // Two-step verification secrets are AES-256-GCM encrypted at rest with a key
  // derived from this. REQUIRED in production (fails closed). Changing it makes
  // enrolled authenticators unreadable (those admins must be reset + re-enroll).
  MFA_ENCRYPTION_KEY: z.string().default(INSECURE_MFA_ENCRYPTION_KEY_DEFAULT),
  // Server-side floor for platform-admin two-step verification. true = always
  // required and the dashboard toggle is locked on. Unset/false = the platform
  // setting (Platform Settings → Two-step sign-in) decides — off by default, in
  // every environment.
  PLATFORM_MFA_REQUIRED: booleanFlag(false),
});

export type ApiConfig = z.infer<typeof ApiConfigSchema>;
