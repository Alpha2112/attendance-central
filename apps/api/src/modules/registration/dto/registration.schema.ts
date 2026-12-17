import { z } from 'zod';

/**
 * Request-body validation for the public onboarding endpoints (SEC-8). Mirrors the
 * service's own `require*` checks (non-empty + ≤255, email format, password ≥ 8) so
 * nothing valid is newly rejected — it just moves the check to the HTTP boundary with
 * a clean 400. The rich register body uses the default (strip unknown keys), the
 * simple token/email bodies are `.strict()`.
 */
const text255 = z.string().trim().min(1).max(255);
const email = z.string().trim().toLowerCase().email('A valid email is required');
const password = z.string().min(8, 'Password must be at least 8 characters');

/** Optional text capped at its `tenants` column width (blank = not provided). */
const optText = (max: number) => z.string().trim().max(max).optional();

export const RegisterSchema = z.object({
  organizationName: text255,
  adminEmail: email,
  adminFullName: text255,
  password,
  tenantCode: z.string().trim().max(255).optional(),
  subdomain: z.string().trim().max(255).optional(),
  timezone: z.string().trim().max(64).optional(),
  // Organisation profile — the same optional fields the platform-admin "Provision
  // Tenant" form collects, capped at their `tenants` column widths (migration 018).
  businessType: optText(100),
  industry: optText(100),
  registrationNumber: optText(100),
  orgEmail: z
    .string()
    .trim()
    .toLowerCase()
    .max(255)
    .refine((v) => v === '' || z.string().email().safeParse(v).success, {
      message: 'Organization email must be a valid email',
    })
    .optional(),
  phone: optText(50),
  website: optText(255),
  country: optText(100),
  address: optText(500),
  currency: optText(10),
});

export const VerifyEmailSchema = z
  .object({ token: z.string().min(1, 'token is required') })
  .strict();

export const ResendVerificationSchema = z.object({ email }).strict();

export const ForgotPasswordSchema = z.object({ email }).strict();

export const ResetPasswordSchema = z
  .object({ token: z.string().min(1, 'token is required'), newPassword: password })
  .strict();

export const AcceptInviteSchema = z
  .object({ token: z.string().min(1, 'token is required'), newPassword: password })
  .strict();

export type ResetTokenInput = z.infer<typeof ResetPasswordSchema>;

// Platform-admin tenant provisioning (authenticated). Lenient; profile fields free-form.
const freeText = z.string().trim().max(255);
export const ProvisionSchema = z.object({
  businessType: freeText.optional(),
  industry: freeText.optional(),
  registrationNumber: freeText.optional(),
  orgEmail: z.string().trim().email().optional(),
  phone: freeText.optional(),
  website: freeText.optional(),
  country: freeText.optional(),
  address: z.string().max(2000).optional(),
  currency: z.string().trim().max(8).optional(),
  logoUrl: z.string().max(2048).optional(),
  organizationName: freeText.optional(),
  adminEmail: z.string().trim().toLowerCase().email().optional(),
  adminFullName: freeText.optional(),
  tenantCode: z.string().trim().max(64).optional(),
  subdomain: z.string().trim().max(255).optional(),
  timezone: z.string().trim().max(64).optional(),
  verifyMethod: z.enum(['EMAIL', 'DIRECT']).optional(),
  verificationNote: z.string().max(2000).optional(),
  verifiedByUserId: z.coerce.number().int().positive().optional(),
});
