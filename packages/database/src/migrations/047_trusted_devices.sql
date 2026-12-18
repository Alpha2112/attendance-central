-- ============================================================================
-- Enterprise Attendance Platform - Migration 047
-- "Remember this device".
--
--   trusted_devices   one row per browser a user chose to remember at sign-in.
--                     For 30 days a sign-in from that browser skips the
--                     two-step code (only when the device was remembered after
--                     passing two-step) and is not flagged as a new device.
--                     The password is always required.
--     token_hash      SHA-256 of a random secret kept in an HttpOnly cookie in
--                     the browser; the secret itself is never stored.
--     with_mfa        1 when the device was remembered on a two-step sign-in;
--                     only those may skip the code later.
--     revoked_at      forgotten by the user, or ended together with all of the
--                     user's sessions (sign out everywhere, password or
--                     two-step changes and resets).
--
-- Rows are removed by the daily session cleanup 7 days after they expire or
-- are revoked. Additive + backward compatible: new table only.
-- ============================================================================

CREATE TABLE IF NOT EXISTS trusted_devices (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  token_hash CHAR(64) NOT NULL,
  with_mfa TINYINT(1) NOT NULL DEFAULT 0,
  ip_address VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  last_used_at DATETIME(6) NULL,
  expires_at DATETIME(6) NOT NULL,
  revoked_at DATETIME(6) NULL,
  revoked_reason VARCHAR(40) NULL,
  UNIQUE KEY uq_trusted_devices_token (token_hash),
  INDEX idx_trusted_devices_user (user_id, revoked_at),
  INDEX idx_trusted_devices_expiry (expires_at),
  CONSTRAINT fk_trusted_devices_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
