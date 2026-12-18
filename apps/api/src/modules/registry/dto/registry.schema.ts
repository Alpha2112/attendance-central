import { z } from 'zod';

/** Organization/tenant/tenant-profile write-body validation (SEC-8). Lenient. */
const text = z.string().trim().max(255);
const idOrNull = z.coerce.number().int().nullable();

export const UpsertOrganizationSchema = z.object({
  code: z.string().trim().max(64).optional(),
  name: text.optional(),
  tenantId: idOrNull.optional(),
  parentId: idOrNull.optional(),
  timezone: z.string().trim().max(64).optional(),
  status: z.string().trim().max(32).optional(),
});

export const UpsertTenantSchema = z.object({
  code: z.string().trim().max(64).optional(),
  name: text.optional(),
  status: z.string().trim().max(32).optional(),
});

export const TenantProfileUpdateSchema = z.object({
  name: text.optional(),
  contactEmail: z.string().trim().email().nullable().optional(),
});
