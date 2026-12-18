-- ============================================================================
-- Enterprise Attendance Platform - Migration 039
-- Handoff ticket workspace binding.
--
-- A cross-subdomain sign-in ticket (user_tokens.type = 'AUTH_HANDOFF') now
-- records the workspace it was authorized for ('admin' or 'tenant:<subdomain>').
-- The session minted from the ticket carries that workspace, so a platform admin
-- can only operate inside a tenant workspace they opened through the audited
-- workspace switcher — not with a password sign-in made on the tenant's host.
--
-- Additive + backward compatible: one nullable column, no backfill
-- (NULL = no workspace binding, the behavior of every token issued before).
-- ============================================================================

ALTER TABLE user_tokens
  ADD COLUMN context VARCHAR(100) NULL AFTER type;
