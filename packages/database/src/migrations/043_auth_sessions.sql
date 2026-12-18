-- ============================================================================
-- Enterprise Attendance Platform - Migration 043
-- Server-side sessions, so signing out actually ends a session.
--
-- Until now a session was only a signed token (12 h); signing out discarded it
-- in the browser but the token itself stayed valid. Every token now carries a
-- session id (`sid`) that must match a live row here:
--
--   auth_sessions.sid           random id carried in the token (never sequential)
--   auth_sessions.family_id     the sign-in this session belongs to: NULL on the
--                               first session of a sign-in; the workspace session
--                               minted by a handoff points at that first row, so
--                               signing out ends the whole sign-in on every host
--   auth_sessions.revoked_at    set on sign-out / sign-out everywhere / password
--                               change or reset; the token is refused from then on
--
-- Additive only: one new table, nothing altered or dropped. Expired rows are
-- removed by a daily cleanup (7 days after expiry).
-- ============================================================================

CREATE TABLE IF NOT EXISTS auth_sessions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  sid CHAR(22) NOT NULL,                     -- base64url of 16 random bytes
  family_id BIGINT NULL,                     -- root session of the same sign-in
  user_id BIGINT NOT NULL,
  workspace VARCHAR(80) NULL,                -- 'admin' | 'tenant:<subdomain>' | NULL
  mfa TINYINT(1) NOT NULL DEFAULT 0,
  ip_address VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  last_seen_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at DATETIME(6) NOT NULL,
  revoked_at DATETIME(6) NULL,
  revoked_reason VARCHAR(40) NULL,           -- LOGOUT | LOGOUT_ALL | PASSWORD_CHANGED | ...
  UNIQUE KEY uq_auth_sessions_sid (sid),
  INDEX idx_auth_sessions_user (user_id, revoked_at),
  INDEX idx_auth_sessions_family (family_id),
  INDEX idx_auth_sessions_expiry (expires_at),
  CONSTRAINT fk_auth_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
