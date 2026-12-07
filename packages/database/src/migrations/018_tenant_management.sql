-- ============================================================================
-- Enterprise Attendance Platform - Migration 018
-- SaaS Phase 2.5 — Enterprise Tenant Management Console.
--
-- Additive only. Extends `tenants` with:
--   * Organization profile fields (business/contact/locale/branding).
--   * A verification dimension SEPARATE from the admin's email verification:
--     verification_status + who/when/how/why.
--   * Lifecycle timestamps (suspended_at, archived_at). The `status` column now
--     spans PENDING | ACTIVE | SUSPENDED | ARCHIVED (TRIAL/EXPIRED are
--     subscription-derived and arrive in Phase 3).
--
-- Existing tenants are grandfathered to VERIFIED (method DIRECT, note explaining
-- the backfill) so the new console shows them correctly and nothing regresses.
-- Tracked once in _schema_migrations by the migrator.
-- ============================================================================

ALTER TABLE tenants
  ADD COLUMN business_type VARCHAR(100) NULL AFTER name,
  ADD COLUMN industry VARCHAR(100) NULL AFTER business_type,
  ADD COLUMN registration_number VARCHAR(100) NULL AFTER industry,
  ADD COLUMN org_email VARCHAR(255) NULL AFTER contact_email,
  ADD COLUMN phone VARCHAR(50) NULL AFTER org_email,
  ADD COLUMN website VARCHAR(255) NULL AFTER phone,
  ADD COLUMN country VARCHAR(100) NULL AFTER website,
  ADD COLUMN address VARCHAR(500) NULL AFTER country,
  ADD COLUMN timezone VARCHAR(64) NOT NULL DEFAULT 'UTC' AFTER address,
  ADD COLUMN currency VARCHAR(10) NULL AFTER timezone,
  ADD COLUMN logo_url VARCHAR(1000) NULL AFTER currency;

ALTER TABLE tenants
  ADD COLUMN verification_status VARCHAR(20) NOT NULL DEFAULT 'UNVERIFIED' AFTER status,
  ADD COLUMN verification_method VARCHAR(20) NULL AFTER verification_status,
  ADD COLUMN verified_by BIGINT NULL AFTER verification_method,
  ADD COLUMN verified_at DATETIME(6) NULL AFTER verified_by,
  ADD COLUMN verification_note VARCHAR(500) NULL AFTER verified_at,
  ADD COLUMN suspended_at DATETIME(6) NULL AFTER verification_note,
  ADD COLUMN archived_at DATETIME(6) NULL AFTER suspended_at,
  ADD INDEX idx_tenant_verification (verification_status);

-- Grandfather every pre-existing tenant as verified so the console is accurate
-- and current behaviour is preserved.
UPDATE tenants
  SET verification_status = 'VERIFIED',
      verification_method = 'DIRECT',
      verified_at = COALESCE(verified_at, created_at, NOW(6)),
      verification_note = COALESCE(verification_note, 'Backfilled on migration 018 (pre-existing tenant).')
  WHERE verification_status = 'UNVERIFIED';
