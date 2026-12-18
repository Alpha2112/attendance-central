import { z } from 'zod';

/** Payment write bodies (SEC-8). The provider webhook body stays loose by design. */
export const InitiatePaymentSchema = z.object({
  planId: z.coerce.number().int().positive().optional(),
  billingCycle: z.enum(['MONTHLY', 'ANNUAL']).optional(),
  provider: z.string().trim().max(64).optional(),
});

export const ConfirmPaymentSchema = z.object({
  outcome: z.enum(['success', 'fail']).optional(),
});
