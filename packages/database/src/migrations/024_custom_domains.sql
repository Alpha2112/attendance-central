-- ============================================================================
-- Enterprise Attendance Platform - Migration 024
-- Tenant Workspaces Phase E — custom domains (future-ready, additive).
--
-- Adds ownership-verification state for a tenant's optional custom domain
-- (e.g. attendance.acme.com). The domain itself lives in tenants.custom_domain
-- (added in migration 023). Routing only honors a custom domain once ACTIVE.
--
-- TLS certificate issuance for custom domains is an edge/ops concern (on-demand
-- certs via the load balancer / Caddy / ACM); it is deliberately NOT modeled
-- here. This migration only tracks DNS ownership verification + activation.
-- ============================================================================

ALTER TABLE tenants
  ADD COLUMN custom_domain_status VARCHAR(20) NOT NULL DEFAULT 'NONE';
  -- NONE | PENDING (added, awaiting DNS) | VERIFIED (ownership proven) | ACTIVE (routable) | FAILED

ALTER TABLE tenants
  ADD COLUMN custom_domain_token VARCHAR(100) NULL;

ALTER TABLE tenants
  ADD COLUMN custom_domain_verified_at DATETIME(6) NULL;
