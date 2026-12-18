-- ============================================================================
-- Enterprise Attendance Platform - Migration 022
-- SaaS Phase 6 — Super-Admin Platform (global oversight).
--
-- Additive. Introduces:
--   * platform_settings       — managed key/value store for global toggles.
--   * platform_metrics_daily  — daily rollup of signups / revenue / churn,
--                               recomputed idempotently from source tables.
--   * impersonation_sessions  — audited, read-only, time-boxed support access.
-- Seeds default platform settings (idempotent).
-- ============================================================================

CREATE TABLE IF NOT EXISTS platform_settings (
  setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
  value JSON NULL,
  description VARCHAR(500) NULL,
  updated_by BIGINT NULL,
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS platform_metrics_daily (
  metric_date DATE NOT NULL PRIMARY KEY,
  signups INT NOT NULL DEFAULT 0,
  new_subscriptions INT NOT NULL DEFAULT 0,
  churned_subscriptions INT NOT NULL DEFAULT 0,
  revenue DECIMAL(14,2) NOT NULL DEFAULT 0,
  payments_count INT NOT NULL DEFAULT 0,
  computed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS impersonation_sessions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  admin_user_id BIGINT NOT NULL,
  tenant_id BIGINT NOT NULL,
  reason VARCHAR(500) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',   -- ACTIVE | ENDED | EXPIRED
  started_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at DATETIME(6) NOT NULL,
  ended_at DATETIME(6) NULL,
  ip_address VARCHAR(64) NULL,
  INDEX idx_imp_admin (admin_user_id, status),
  INDEX idx_imp_tenant (tenant_id, status),
  CONSTRAINT fk_imp_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Default platform settings (JSON-typed values; idempotent).
INSERT IGNORE INTO platform_settings (setting_key, value, description)
  VALUES ('public_registration_enabled', 'true', 'Allow tenants to self-register at /register.');
INSERT IGNORE INTO platform_settings (setting_key, value, description)
  VALUES ('default_trial_days', '14', 'Default trial length applied when a tenant starts a trial.');
INSERT IGNORE INTO platform_settings (setting_key, value, description)
  VALUES ('maintenance_banner_enabled', 'false', 'Show a platform-wide maintenance banner to all users.');
INSERT IGNORE INTO platform_settings (setting_key, value, description)
  VALUES ('maintenance_message', '""', 'Message shown in the maintenance banner when enabled.');
