import { z } from 'zod';

/**
 * Validation for integration create/update bodies (SEC-8, tenant-write tier).
 * Intentionally LENIENT to match the service's real behavior and not break working
 * flows: the guided wizard creates with an EMPTY endpoint, and almost everything is
 * optional. It adds type safety (reject wrong types / unknown signing modes /
 * malformed filterRules) and strips unknown keys, without newly rejecting valid
 * requests. Enums are optional — the service applies its own defaults when omitted.
 */
const authType = z.enum(['HMAC_SHA256', 'ED25519', 'NONE']);
const targetType = z.enum(['HRMS_WEBHOOK', 'ERP_SYNC', 'WEBHOOK', 'CUSTOM']);
// PENDING = created/re-keyed but not yet activated: the guided wizard creates with it
// and key rotation sets it. Delivery only targets ACTIVE, so PENDING never receives.
const status = z.enum(['ACTIVE', 'PENDING', 'PAUSED', 'DISABLED']);
const count = z.coerce.number().int().min(0);
const branchId = z.union([z.number(), z.string()]);
const filterRules = z.union([z.record(z.unknown()), z.string()]);

/** Fields shared by create + update (all optional here). */
const common = {
  targetType: targetType.optional(),
  organizationId: z.string().optional(),
  tenantId: z.string().optional(),
  authType: authType.optional(),
  eventTypes: z.string().optional(),
  retryLimit: count.optional(),
  timeoutMs: count.optional(),
  status: status.optional(),
  setupStatus: z.string().optional(),
  branchId: branchId.optional(),
  deviceCode: z.string().optional(),
  punchTypes: z.string().optional(),
  filterRules: filterRules.optional(),
};

export const CreateIntegrationSchema = z.object({
  // `name` is the one contractually-required field (the UI always sends it).
  name: z.string().trim().min(1, 'name is required').max(255),
  // Endpoint is optional — the guided wizard creates before it is known.
  endpointUrl: z.string().optional(),
  ...common,
});

export const UpdateIntegrationSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  endpointUrl: z.string().optional(),
  ...common,
});

/** `POST /integrations/:id/setup` — advance the guided-setup lifecycle. */
export const AdvanceSetupSchema = z.object({ to: z.string().trim().max(64).optional() });

/** `POST /integrations/test-reachability` — a pre-save signed test dispatch. */
export const TestReachabilitySchema = z.object({
  endpointUrl: z.string().optional(),
  authType: authType.optional(),
  integrationId: z.coerce.number().int().positive().optional(),
  timeoutMs: count.optional(),
});
