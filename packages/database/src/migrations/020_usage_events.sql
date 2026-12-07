-- ============================================================================
-- Enterprise Attendance Platform - Migration 020
-- SaaS Phase 4 — feature-usage event log.
--
-- Records each tenant feature invocation (manual sync, bulk import, webhooks,
-- punch-log recovery) so usage-over-time can be charted per tenant. Written
-- fire-and-forget by the FeatureGuard; append-only, no updates. Additive.
-- ============================================================================

CREATE TABLE IF NOT EXISTS usage_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  tenant_id BIGINT NOT NULL,
  feature_code VARCHAR(50) NOT NULL,
  actor_user_id BIGINT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX idx_usage_tenant_feature (tenant_id, feature_code, created_at),
  INDEX idx_usage_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
