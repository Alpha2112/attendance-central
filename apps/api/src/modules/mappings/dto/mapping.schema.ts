import { z } from 'zod';

/**
 * Validation for mapping write bodies (SEC-8, tenant-write tier).
 *
 * Single create/update: `externalEmployeeId` + `vendorUserId` required on create
 * (the service inserts them directly); everything else optional; `status` enum when
 * present; `deviceId` coerced; `organizationId` number|string.
 *
 * Bulk validate/import: validate the ENVELOPE only (`rows` must be an array of
 * objects). The service is deliberately designed to validate each row and report
 * per-row issues, so row content is NOT rejected at the boundary.
 */
const status = z.enum(['ACTIVE', 'INACTIVE']);
const deviceId = z.coerce.number().int().positive();
const organizationId = z.union([z.number(), z.string()]);

const optionalFields = {
  employeeName: z.string().optional(),
  department: z.string().optional(),
  deviceId: deviceId.optional(),
  deviceCode: z.string().optional(),
  vendorEmployeeCode: z.string().optional(),
  cardNo: z.string().optional(),
  status: status.optional(),
  organizationId: organizationId.optional(),
};

export const CreateMappingSchema = z.object({
  externalEmployeeId: z.string().trim().min(1, 'externalEmployeeId is required').max(255),
  vendorUserId: z.string().trim().min(1, 'vendorUserId is required').max(255),
  ...optionalFields,
});

export const UpdateMappingSchema = z.object({
  externalEmployeeId: z.string().trim().min(1).max(255).optional(),
  vendorUserId: z.string().trim().min(1).max(255).optional(),
  ...optionalFields,
});

/**
 * Hard cap on rows accepted in one bulk validate/import request (DoS guard).
 *
 * The import wizard posts the whole file in a single request (one row per
 * employee×terminal expansion, no client chunking), and each bulk call does
 * full-table scans + builds in-memory lookup maps + iterates every row — so an
 * unbounded `rows` array is an availability risk. 50k is far above any realistic
 * enterprise import (the 25 MB Fastify body limit already caps raw payload at
 * ~125k small rows) while bounding memory/CPU for a malicious payload. If a
 * genuine import ever exceeds this, chunk it client-side rather than raising the
 * cap unboundedly.
 */
export const MAX_BULK_IMPORT_ROWS = 50_000;

// Envelope-only for bulk: rows must be an array of objects (capped at
// MAX_BULK_IMPORT_ROWS); per-row CONTENT validation is the service's job (it
// returns row-level issues, not a 400).
const bulkEnvelope = {
  rows: z
    .array(z.record(z.unknown()))
    .max(MAX_BULK_IMPORT_ROWS, `rows exceeds the ${MAX_BULK_IMPORT_ROWS}-row limit per request`),
  defaults: z.record(z.unknown()).optional(),
};
export const BulkValidateSchema = z.object(bulkEnvelope);
export const BulkImportSchema = z.object(bulkEnvelope);
