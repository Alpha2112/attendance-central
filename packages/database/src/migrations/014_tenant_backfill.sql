-- ============================================================================
-- Enterprise Attendance Platform - Migration 014
-- SaaS Phase 1 — Multi-tenant foundation: default tenant + tenant_id backfill.
--
-- The schema has carried `tenant_id` (nullable) on every core table since 001,
-- but it was never populated. This migration is fully ADDITIVE and IDEMPOTENT:
--   1. Ensures a single default tenant ("TECHIVE") exists.
--   2. Links every organization without a tenant to it.
--   3. Backfills tenant_id on all tenant-owned tables from their organization's
--      tenant_id, so row-level isolation (Phase 1) returns exactly the data the
--      caller's tenant already owns. Existing single-tenant data all lands under
--      the one default tenant, so nothing is hidden or orphaned when isolation
--      turns on and no existing behaviour changes.
--
-- No columns are added or dropped and no rows are deleted, so partitioning on the
-- punch tables is untouched. Safe to re-run (every write is guarded by IS NULL /
-- INSERT IGNORE). Tracked once in _schema_migrations by the migrator.
-- ============================================================================

-- 1. Default tenant (idempotent via the UNIQUE code).
INSERT IGNORE INTO tenants (code, name, status) VALUES ('TECHIVE', 'Techive', 'ACTIVE');

-- 2. Attach orphan organizations to the default tenant.
UPDATE organizations
  SET tenant_id = (SELECT id FROM tenants WHERE code = 'TECHIVE' LIMIT 1)
  WHERE tenant_id IS NULL;

-- 3. Backfill tenant_id from each row's organization (only where still NULL).
UPDATE branches b JOIN organizations o ON o.id = b.organization_id
  SET b.tenant_id = o.tenant_id WHERE b.tenant_id IS NULL;

UPDATE devices d JOIN organizations o ON o.id = d.organization_id
  SET d.tenant_id = o.tenant_id WHERE d.tenant_id IS NULL;

UPDATE device_employee_mappings m JOIN organizations o ON o.id = m.organization_id
  SET m.tenant_id = o.tenant_id WHERE m.tenant_id IS NULL;

UPDATE integrations i JOIN organizations o ON o.id = i.organization_id
  SET i.tenant_id = o.tenant_id WHERE i.tenant_id IS NULL;

UPDATE audit_logs a JOIN organizations o ON o.id = a.organization_id
  SET a.tenant_id = o.tenant_id WHERE a.tenant_id IS NULL;

UPDATE attendance_logs a JOIN organizations o ON o.id = a.organization_id
  SET a.tenant_id = o.tenant_id WHERE a.tenant_id IS NULL;

UPDATE raw_punch_logs r JOIN organizations o ON o.id = r.organization_id
  SET r.tenant_id = o.tenant_id WHERE r.tenant_id IS NULL;
