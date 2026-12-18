import { z } from 'zod';

/**
 * Request-body validation schemas for the auth endpoints (SEC-8). Applied via
 * `zodBody(...)` in the controller so untrusted input is validated at the HTTP
 * boundary with a clean 400, replacing the ad-hoc manual null checks.
 */
export const LoginSchema = z
  .object({
    email: z.string().trim().min(1, 'email is required').email('must be a valid email'),
    password: z.string().min(1, 'password is required'),
    // "Remember this device": skip the two-step code here for 30 days.
    remember: z.boolean().optional(),
  })
  .strict();
export type LoginInput = z.infer<typeof LoginSchema>;

export const ChangePasswordSchema = z
  .object({
    // currentPassword must simply match the stored one (any length) — don't impose a
    // policy that could lock out an existing short password.
    currentPassword: z.string().min(1, 'currentPassword is required'),
    newPassword: z.string().min(8, 'newPassword must be at least 8 characters'),
  })
  .strict();
export type ChangePasswordInput = z.infer<typeof ChangePasswordSchema>;

export const HandoffExchangeSchema = z
  .object({
    ticket: z.string().min(1, 'ticket is required'),
  })
  .strict();
export type HandoffExchangeInput = z.infer<typeof HandoffExchangeSchema>;

/**
 * `POST /auth/handoff` — the body is OPTIONAL (no target = default destination).
 * Preprocess null/undefined → {} so an empty POST is accepted; `target`, when sent,
 * must be an object (the server authorizes the actual workspace target).
 */
export const HandoffSchema = z.preprocess(
  (v) => (v == null ? {} : v),
  z.object({ target: z.record(z.unknown()).optional() }),
);

/** Two-step sign-in: the challenge from /auth/login (+ a code where needed). */
export const MfaChallengeSchema = z
  .object({ challenge: z.string().min(1, 'challenge is required').max(200) })
  .strict();
export type MfaChallengeInput = z.infer<typeof MfaChallengeSchema>;

export const MfaCodeSchema = z
  .object({
    challenge: z.string().min(1, 'challenge is required').max(200),
    // A 6-digit authenticator code or a recovery code like "7KQ4-M2XD-9PRA".
    code: z.string().min(1, 'code is required').max(32),
    remember: z.boolean().optional(),
  })
  .strict();
export type MfaCodeInput = z.infer<typeof MfaCodeSchema>;
