import { z } from 'zod';

/** Recovery resend body (SEC-8). Lenient — the service validates ownership + ids. */
export const RedeliverSchema = z.object({
  // Bounded at the edge too (the service re-checks after de-duplication).
  eventIds: z.array(z.string()).max(500).optional(),
  integrationId: z.coerce.number().int().positive().optional(),
});
