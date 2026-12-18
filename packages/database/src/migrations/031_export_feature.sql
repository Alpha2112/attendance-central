-- ============================================================================
-- Enterprise Attendance Platform - Migration 031
-- Subscription feature catalog — add the `export` entitlement.
--
-- Adds the `export` feature (data/CSV export of a tenant's own records) to the
-- plan feature catalog so it appears in the Billing & Plans feature list and
-- the plan editor, and can be toggled per plan.
--
-- Additive + idempotent (INSERT IGNORE). Seeds the row for every EXISTING plan:
--   FREE   -> disabled
--   others -> enabled (so current subscribers keep export access once it is
--             enforced; the platform admin can disable it per plan in the editor).
-- New plans created after this migration get their rows via the plan editor
-- (writeFeatures seeds all FEATURE_CODES), so no ongoing seeding is needed here.
-- ============================================================================

INSERT IGNORE INTO plan_features (plan_id, feature_code, enabled)
  SELECT p.id, 'export', CASE p.code WHEN 'FREE' THEN 0 ELSE 1 END
  FROM plans p;
