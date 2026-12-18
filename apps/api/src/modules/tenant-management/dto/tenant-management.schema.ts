import { z } from 'zod';

/** Platform tenant-management write bodies (SEC-8). Lenient — admin-gated. */
const text = z.string().trim().max(255);
const note = z.string().max(2000).optional();

export const ProvisionTenantSchema = z.object({
  // Tenant profile (free-form business fields)
  businessType: text.optional(),
  industry: text.optional(),
  registrationNumber: text.optional(),
  orgEmail: z.string().trim().email().optional(),
  phone: text.optional(),
  website: text.optional(),
  country: text.optional(),
  address: z.string().max(2000).optional(),
  currency: z.string().trim().max(8).optional(),
  logoUrl: z.string().max(2048).optional(),
  // Provisioning
  organizationName: text.optional(),
  tenantCode: z.string().trim().max(64).optional(),
  subdomain: z.string().trim().max(255).optional(),
  timezone: z.string().trim().max(64).optional(),
  adminFullName: text.optional(),
  adminEmail: z.string().trim().toLowerCase().email().optional(),
  verifyMethod: z.enum(['EMAIL', 'DIRECT']).optional(),
  verificationNote: note,
  verifiedByUserId: z.coerce.number().int().positive().optional(),
});

export const VerifyTenantSchema = z.object({
  decision: z.enum(['VERIFY', 'REJECT']).optional(),
  note,
});

export const LifecycleSchema = z.object({ note });

export const BulkTenantSchema = z.object({
  ids: z.array(z.coerce.number().int().positive()).optional(),
  action: z.enum(['activate', 'suspend', 'archive', 'verify']).optional(),
  note,
});

export const SetVerifiedSchema = z.object({ verified: z.boolean().optional() });
export const SubdomainBodySchema = z.object({ subdomain: z.string().trim().max(255).optional() });
export const DomainBodySchema = z.object({ domain: z.string().trim().max(255).optional() });
