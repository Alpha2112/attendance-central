-- ============================================================================
-- Enterprise Attendance Platform - Migration 021
-- SaaS Phase 5 — Billing: payments, invoices, activation codes.
--
-- The payment GATEWAY (Chapa / Telebirr) is mocked for now via a simulated
-- checkout; the schema and flow are production-shaped so the real provider calls
-- drop into the same interface later. Activation codes are a real, admin-issued
-- per-tenant activation mechanism (single-use, expiring). Additive.
-- ============================================================================

CREATE TABLE IF NOT EXISTS payments (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  tenant_id BIGINT NOT NULL,
  plan_id BIGINT NULL,
  provider VARCHAR(20) NOT NULL DEFAULT 'MOCK',   -- MOCK | CHAPA | TELEBIRR
  tx_ref VARCHAR(100) NOT NULL UNIQUE,
  amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  currency VARCHAR(10) NOT NULL DEFAULT 'ETB',
  billing_cycle VARCHAR(20) NOT NULL DEFAULT 'MONTHLY',
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING',   -- PENDING | SUCCESS | FAILED | CANCELED
  simulated TINYINT(1) NOT NULL DEFAULT 1,
  checkout_url VARCHAR(1000) NULL,
  provider_ref VARCHAR(255) NULL,
  raw_response JSON NULL,
  created_by BIGINT NULL,
  verified_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  INDEX idx_pay_tenant (tenant_id, created_at),
  INDEX idx_pay_status (status),
  CONSTRAINT fk_pay_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE CASCADE,
  CONSTRAINT fk_pay_plan FOREIGN KEY (plan_id) REFERENCES plans (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS invoices (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  tenant_id BIGINT NOT NULL,
  subscription_id BIGINT NULL,
  payment_id BIGINT NULL,
  number VARCHAR(50) NOT NULL UNIQUE,
  plan_code VARCHAR(50) NULL,
  amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  currency VARCHAR(10) NOT NULL DEFAULT 'ETB',
  billing_cycle VARCHAR(20) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PAID',      -- PAID | PENDING | VOID
  period_start DATETIME(6) NULL,
  period_end DATETIME(6) NULL,
  issued_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  paid_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX idx_inv_tenant (tenant_id, issued_at),
  CONSTRAINT fk_inv_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS activation_codes (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  code_hash VARCHAR(64) NOT NULL UNIQUE,           -- SHA-256 of the opaque code
  code_prefix VARCHAR(16) NOT NULL,                -- display hint (first chars)
  tenant_id BIGINT NOT NULL,                        -- per-tenant code
  plan_id BIGINT NULL,                              -- plan granted on redemption
  billing_cycle VARCHAR(20) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',     -- ACTIVE | REDEEMED | REVOKED | EXPIRED
  note VARCHAR(500) NULL,
  created_by BIGINT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at DATETIME(6) NULL,
  redeemed_at DATETIME(6) NULL,
  redeemed_by_user_id BIGINT NULL,
  INDEX idx_ac_tenant (tenant_id, status),
  CONSTRAINT fk_ac_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE CASCADE,
  CONSTRAINT fk_ac_plan FOREIGN KEY (plan_id) REFERENCES plans (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
