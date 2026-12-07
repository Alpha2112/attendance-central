-- ============================================================================
-- Enterprise Attendance Platform - Migration 017
-- SaaS Phase 2 — mark pre-existing accounts as email-verified.
--
-- Migration 016 added users.email_verified_at (NULL). Phase 2 blocks login until
-- an account is verified, so every account that already existed before onboarding
-- was introduced is grandfathered in as verified (using its creation time). New
-- self-serve registrations happen after this runs and correctly stay NULL until
-- the user clicks their verification link. Additive, idempotent.
-- ============================================================================

UPDATE users
  SET email_verified_at = COALESCE(created_at, NOW(6))
  WHERE email_verified_at IS NULL;
