-- ============================================================================
-- Enterprise Attendance Platform - Migration 040
-- Two-step verification (TOTP authenticator app) for platform admins.
--
--   users.mfa_secret_enc       AES-256-GCM encrypted TOTP secret (MFA_ENCRYPTION_KEY);
--                              set at enrollment start, active once mfa_enabled_at is set.
--   users.mfa_enabled_at       when enrollment was confirmed with a valid code.
--   users.mfa_last_step        last accepted 30-second TOTP step (a code is never
--                              accepted twice).
--   users.mfa_recovery_hashes  JSON array of SHA-256 hashes of unused one-time
--                              recovery codes (the codes are shown once, never stored).
--   user_tokens.attempts       wrong codes entered against a sign-in challenge; the
--                              challenge is invalidated after the limit.
--
-- Additive + backward compatible: nullable / defaulted columns, no backfill.
-- ============================================================================

ALTER TABLE users
  ADD COLUMN mfa_secret_enc VARCHAR(255) NULL,
  ADD COLUMN mfa_enabled_at DATETIME(6) NULL,
  ADD COLUMN mfa_last_step BIGINT NULL,
  ADD COLUMN mfa_recovery_hashes TEXT NULL;

ALTER TABLE user_tokens
  ADD COLUMN attempts INT NOT NULL DEFAULT 0 AFTER context;
