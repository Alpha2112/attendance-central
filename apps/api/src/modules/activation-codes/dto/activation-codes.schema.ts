import { z } from 'zod';

/** Activation-code write bodies (SEC-8). Lenient — admin-gated. */
export const GenerateCodeSchema = z.object({
  tenantId: z.coerce.number().int().positive().optional(),
  planId: z.coerce.number().int().positive().optional(),
  billingCycle: z.enum(['MONTHLY', 'ANNUAL']).optional(),
  note: z.string().max(2000).optional(),
  expiresDays: z.coerce.number().int().positive().optional(),
});

export const RedeemCodeSchema = z.object({ code: z.string().trim().max(128).optional() });
