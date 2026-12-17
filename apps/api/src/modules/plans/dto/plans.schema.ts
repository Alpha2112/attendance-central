import { z } from 'zod';

/**
 * Validation for the plans/subscriptions/plan-request write bodies (SEC-8, admin
 * tenant-write tier). Lenient and type-focused — these are permission-gated admin
 * endpoints whose services apply their own defaults — so fields stay optional while
 * types, enums and numeric ranges are validated and unknown keys are stripped. No
 * valid admin request is newly rejected.
 */
const billingCycle = z.enum(['MONTHLY', 'ANNUAL']);
const money = z.coerce.number().min(0);
const posInt = z.coerce.number().int().positive();
const nonNegIntOrNull = z.coerce.number().int().min(0).nullable();

// ---- Plans (create / update) ----
export const PlanSchema = z.object({
  code: z.string().trim().max(64).optional(),
  name: z.string().trim().max(255).optional(),
  description: z.string().nullable().optional(),
  priceMonthly: money.optional(),
  priceAnnual: money.optional(),
  currency: z.string().trim().max(8).optional(),
  maxUsers: nonNegIntOrNull.optional(),
  maxDevices: nonNegIntOrNull.optional(),
  deviceModelLimit: nonNegIntOrNull.optional(),
  allowedVendors: z.array(z.string()).nullable().optional(),
  trialDays: z.coerce.number().int().min(0).optional(),
  isPublic: z.boolean().optional(),
  status: z.string().trim().max(32).optional(),
  sortOrder: z.coerce.number().int().optional(),
  features: z.record(z.boolean()).optional(),
});

// ---- Subscriptions ----
export const AssignSubscriptionSchema = z.object({
  planId: posInt.optional(),
  billingCycle: billingCycle.optional(),
  startTrial: z.boolean().optional(),
  overrides: z
    .object({
      maxUsers: nonNegIntOrNull.optional(),
      maxDevices: nonNegIntOrNull.optional(),
      deviceModelLimit: nonNegIntOrNull.optional(),
      allowedVendors: z.array(z.string()).nullable().optional(),
      features: z.record(z.boolean()).optional(),
    })
    .optional(),
});

export const ExtendSubscriptionSchema = z.object({
  // A positive number of days when provided; the service defaults when omitted.
  days: posInt.optional(),
});

// ---- Plan requests ----
export const CreatePlanRequestSchema = z.object({
  planId: posInt.optional(),
  billingCycle: billingCycle.optional(),
  reason: z.string().max(2000).optional(),
});

/** Shared small admin note bodies (approve/reject/request-info/respond). */
export const CommentSchema = z.object({ comment: z.string().max(2000).optional() }).strict();
export const MessageSchema = z.object({ message: z.string().max(2000).optional() }).strict();
