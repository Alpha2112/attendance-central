import { z } from 'zod';

/** Punch write bodies (SEC-8). The public device-push payload is validated in the
 *  service (defensive JSON parse + object guard); these cover the authenticated
 *  manual-sync + ingest endpoints. Lenient to match the services. */
export const ManualSyncFetchSchema = z.object({
  deviceId: z.union([z.number(), z.string()]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});

export const ManualSyncCommitSchema = z.object({
  jobId: z.coerce.number().int().optional(),
  rows: z.array(z.record(z.unknown())).optional(),
});

export const IngestPunchSchema = z.object({
  organizationId: z.union([z.number(), z.string()]).optional(),
  deviceCode: z.string().optional(),
  deviceId: z.coerce.number().int().optional(),
  employeeId: z.string().optional(),
  vendorUserId: z.string().optional(),
  punchType: z.enum(['IN', 'OUT', 'BREAK_OUT', 'BREAK_IN']).optional(),
  verificationType: z.enum(['FACE', 'FINGERPRINT', 'CARD', 'PIN', 'QR']).optional(),
  cardNo: z.string().optional(),
  source: z.enum(['PUSH', 'PULL', 'REALTIME']).optional(),
});

/**
 * GET /punches query params (SEC-8, query tier). Query values arrive as strings,
 * so numerics are coerced. Lenient to match the service: every field optional,
 * unknown keys stripped. `limit` is coerced to a positive int (the service still
 * clamps to 100) — this turns a malformed `limit=abc`/`limit=-5` from a 500 into
 * a clean 400. Filter strings are not format-restricted, so no previously-working
 * filter is newly rejected.
 */
export const PunchQuerySchema = z.object({
  organizationId: z.union([z.number(), z.string()]).optional(),
  employeeId: z.string().optional(),
  deviceId: z.coerce.number().int().positive().optional(),
  deviceCode: z.string().optional(),
  date: z.string().optional(),
  search: z.string().optional(),
  vendor: z.string().max(50).optional(),
  punchType: z.string().max(30).optional(),
  syncMode: z.enum(['AUTOMATIC', 'MANUAL']).optional(),
  limit: z.coerce.number().int().positive().optional(),
  cursorTime: z.string().optional(),
  cursorId: z.coerce.number().int().positive().optional(),
});

/** POST /punches/purge — destructive, so the caller must confirm explicitly. */
export const PurgePunchesSchema = z.object({ confirm: z.boolean().optional() }).optional();
