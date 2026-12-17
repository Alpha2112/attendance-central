import { z } from 'zod';

/** Platform write bodies (SEC-8). `settings` is the required settings map. */
export const UpdateSettingsSchema = z.object({ settings: z.record(z.unknown()) });
export const StartImpersonationSchema = z.object({ reason: z.string().max(2000).optional() });

/**
 * GET /platform query params (SEC-8, query tier). Lenient: all optional, unknown
 * keys stripped. `from`/`to` stay plain strings — the service already ignores a
 * malformed date and defaults, so format-rejecting here would be a behavior change.
 * `page`/`pageSize` are coerced to positive ints (service clamps page≥1, pageSize
 * 5–100), turning a malformed value into a clean 400 not a 500.
 */
export const AnalyticsQuerySchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
});

export const AuditQuerySchema = z.object({
  search: z.string().optional(),
  action: z.string().optional(),
  module: z.string().optional(),
  status: z.string().optional(),
  role: z.string().optional(),
  ip: z.string().optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  sort: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().optional(),
});
