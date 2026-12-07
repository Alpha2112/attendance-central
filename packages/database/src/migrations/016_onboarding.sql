-- ============================================================================
-- Enterprise Attendance Platform - Migration 016
-- SaaS Phase 2 — Tenant registration & onboarding.
--
-- Additive only:
--   * users.email_verified_at  — NULL until the user confirms their email.
--   * tenants.contact_email     — the tenant's primary contact / billing email.
--   * user_tokens               — single-use, hashed, expiring tokens backing
--                                 email verification, password reset and invites.
--
-- Tokens are never stored in the clear (only their SHA-256 hex hash), carry an
-- expiry, and are marked used_at once consumed. Tracked once in
-- _schema_migrations by the migrator.
-- ============================================================================

ALTER TABLE users
  ADD COLUMN email_verified_at DATETIME(6) NULL AFTER status;

ALTER TABLE tenants
  ADD COLUMN contact_email VARCHAR(255) NULL AFTER name;

CREATE TABLE IF NOT EXISTS user_tokens (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  type VARCHAR(30) NOT NULL,              -- EMAIL_VERIFY | PASSWORD_RESET | INVITE
  token_hash VARCHAR(64) NOT NULL,        -- SHA-256 hex of the opaque token
  expires_at DATETIME(6) NOT NULL,
  used_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_user_tokens_hash (token_hash),
  INDEX idx_user_tokens_user_type (user_id, type),
  INDEX idx_user_tokens_expiry (expires_at),
  CONSTRAINT fk_user_tokens_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
