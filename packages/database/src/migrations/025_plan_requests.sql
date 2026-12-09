-- ============================================================================
-- Enterprise Attendance Platform - Migration 025
-- Billing: tenant plan-change requests + platform-admin approval workflow.
--
-- A tenant admin submits a request to change plan; it does NOT change the active
-- plan. A platform admin reviews and approves/rejects/asks for more info. On
-- approval the tenant's subscription is updated (entitlements derive from it).
-- The table itself is the request + decision history. Additive.
-- ============================================================================

CREATE TABLE IF NOT EXISTS plan_requests (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  tenant_id BIGINT NOT NULL,
  requested_plan_id BIGINT NOT NULL,                 -- the plan the tenant wants
  current_plan_id BIGINT NULL,                       -- snapshot of the plan at request time
  billing_cycle VARCHAR(20) NOT NULL DEFAULT 'MONTHLY',
  kind VARCHAR(20) NOT NULL DEFAULT 'CHANGE',         -- NEW | UPGRADE | DOWNGRADE | CHANGE
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING',      -- PENDING | MORE_INFO | APPROVED | REJECTED | WITHDRAWN | CANCELLED
  reason VARCHAR(1000) NULL,                          -- tenant's explanation
  decision_comment VARCHAR(1000) NULL,               -- platform admin's approve/reject/more-info note
  requested_by BIGINT NULL,                          -- user who submitted it
  decided_by BIGINT NULL,                            -- platform admin who decided
  decided_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  INDEX idx_pr_tenant (tenant_id, status),
  INDEX idx_pr_status (status, created_at),
  CONSTRAINT fk_pr_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE CASCADE,
  CONSTRAINT fk_pr_req_plan FOREIGN KEY (requested_plan_id) REFERENCES plans (id) ON DELETE CASCADE,
  CONSTRAINT fk_pr_cur_plan FOREIGN KEY (current_plan_id) REFERENCES plans (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
