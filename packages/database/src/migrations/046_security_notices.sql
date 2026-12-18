-- ============================================================================
-- Enterprise Attendance Platform - Migration 046
-- Notification bell: account security events.
--
--   security_notices   one row per security event on a user's account — password
--                      changed / reset (self or by an administrator) and
--                      two-step sign-in changes (on, off, replaced, reset, new or
--                      used recovery codes, locked). Shown in that user's bell.
--     actor_family_id  the sign-in (auth_sessions root id) that made the change,
--                      so it is not "unread" in the browser that did it.
--     by_admin         an administrator did it; the admin's IP / browser are
--                      never stored here (only in the audit log).
--
-- Rows older than 90 days are removed by the daily session cleanup.
-- Additive + backward compatible: new table only.
-- ============================================================================

CREATE TABLE IF NOT EXISTS security_notices (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  kind VARCHAR(40) NOT NULL,
  detail VARCHAR(300) NULL,
  ip_address VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  by_admin TINYINT(1) NOT NULL DEFAULT 0,
  actor_family_id BIGINT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX idx_security_notices_user (user_id, id),
  INDEX idx_security_notices_created (created_at),
  CONSTRAINT fk_security_notices_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
