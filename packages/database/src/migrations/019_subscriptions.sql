-- ============================================================================
-- Enterprise Attendance Platform - Migration 019
-- SaaS Phase 3 — Subscription plans & entitlements.
--
-- Additive. Introduces:
--   * plans          — platform-managed packages (limits + pricing).
--   * plan_features  — per-plan feature toggles.
--   * subscriptions  — one per tenant (plan + lifecycle + optional overrides).
-- Seeds three editable starter plans (Free / Pro / Enterprise).
--
-- Enforcement policy (applied in the app layer): a tenant with NO subscription
-- keeps unlimited access, so every existing tenant is grandfathered and nothing
-- breaks. Limits engage only once a plan is assigned. Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS plans (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(50) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  description VARCHAR(500) NULL,
  price_monthly DECIMAL(12,2) NOT NULL DEFAULT 0,
  price_annual DECIMAL(12,2) NOT NULL DEFAULT 0,
  currency VARCHAR(10) NOT NULL DEFAULT 'USD',
  max_users INT NULL,                 -- NULL = unlimited
  max_devices INT NULL,               -- NULL = unlimited
  device_model_limit INT NULL,        -- NULL = unlimited distinct models
  allowed_vendors JSON NULL,          -- NULL = all vendors allowed
  trial_days INT NOT NULL DEFAULT 0,
  is_public TINYINT(1) NOT NULL DEFAULT 1,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS plan_features (
  plan_id BIGINT NOT NULL,
  feature_code VARCHAR(50) NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (plan_id, feature_code),
  CONSTRAINT fk_pf_plan FOREIGN KEY (plan_id) REFERENCES plans (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS subscriptions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  tenant_id BIGINT NOT NULL,
  plan_id BIGINT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',   -- TRIAL|ACTIVE|PAST_DUE|EXPIRED|CANCELED
  billing_cycle VARCHAR(20) NOT NULL DEFAULT 'MONTHLY',
  current_period_start DATETIME(6) NULL,
  current_period_end DATETIME(6) NULL,
  trial_ends_at DATETIME(6) NULL,
  grace_until DATETIME(6) NULL,
  canceled_at DATETIME(6) NULL,
  override_max_users INT NULL,
  override_max_devices INT NULL,
  override_device_model_limit INT NULL,
  override_allowed_vendors JSON NULL,
  override_features JSON NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_subscription_tenant (tenant_id),
  INDEX idx_sub_status (status),
  INDEX idx_sub_period (current_period_end),
  CONSTRAINT fk_sub_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE CASCADE,
  CONSTRAINT fk_sub_plan FOREIGN KEY (plan_id) REFERENCES plans (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Starter plans (editable).
INSERT IGNORE INTO plans (code, name, description, price_monthly, price_annual, max_users, max_devices, device_model_limit, trial_days, sort_order)
  VALUES ('FREE', 'Free', 'Starter plan for evaluation.', 0, 0, 3, 2, 1, 14, 1);
INSERT IGNORE INTO plans (code, name, description, price_monthly, price_annual, max_users, max_devices, device_model_limit, trial_days, sort_order)
  VALUES ('PRO', 'Pro', 'Growing teams with manual sync, bulk import and webhooks.', 49, 490, 25, 50, 3, 0, 2);
INSERT IGNORE INTO plans (code, name, description, price_monthly, price_annual, max_users, max_devices, device_model_limit, trial_days, sort_order)
  VALUES ('ENTERPRISE', 'Enterprise', 'Unlimited scale with every feature.', 199, 1990, NULL, NULL, NULL, 0, 3);

-- Per-plan feature toggles (all five features seeded per plan so the editor shows them).
INSERT IGNORE INTO plan_features (plan_id, feature_code, enabled)
  SELECT p.id, f.code, CASE p.code
    WHEN 'FREE' THEN 0
    WHEN 'PRO' THEN f.pro
    ELSE 1 END
  FROM plans p
  CROSS JOIN (
    SELECT 'manual_sync' AS code, 1 AS pro
    UNION ALL SELECT 'bulk_import', 1
    UNION ALL SELECT 'webhooks', 1
    UNION ALL SELECT 'manual_webhook_delivery', 0
    UNION ALL SELECT 'punch_log_recovery', 0
  ) f
  WHERE p.code IN ('FREE', 'PRO', 'ENTERPRISE');
