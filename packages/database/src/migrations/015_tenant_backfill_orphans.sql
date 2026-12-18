-- ============================================================================
-- Enterprise Attendance Platform - Migration 015
-- SaaS Phase 1 — sweep orphaned rows into the default tenant.
--
-- Migration 014 backfilled tenant_id via a JOIN to organizations. Any row whose
-- organization_id has no matching organization (pre-existing orphaned data) was
-- therefore skipped and left with tenant_id = NULL — which, under row-level
-- isolation, would make it invisible to every tenant. To honour "nothing is
-- hidden", assign any still-NULL tenant_id to the default tenant so the data
-- stays visible to the single existing tenant. Additive and idempotent.
-- ============================================================================

UPDATE attendance_logs
  SET tenant_id = (SELECT id FROM tenants WHERE code = 'TECHIVE' LIMIT 1)
  WHERE tenant_id IS NULL;

UPDATE raw_punch_logs
  SET tenant_id = (SELECT id FROM tenants WHERE code = 'TECHIVE' LIMIT 1)
  WHERE tenant_id IS NULL;

UPDATE devices
  SET tenant_id = (SELECT id FROM tenants WHERE code = 'TECHIVE' LIMIT 1)
  WHERE tenant_id IS NULL;

UPDATE device_employee_mappings
  SET tenant_id = (SELECT id FROM tenants WHERE code = 'TECHIVE' LIMIT 1)
  WHERE tenant_id IS NULL;

UPDATE integrations
  SET tenant_id = (SELECT id FROM tenants WHERE code = 'TECHIVE' LIMIT 1)
  WHERE tenant_id IS NULL;

UPDATE branches
  SET tenant_id = (SELECT id FROM tenants WHERE code = 'TECHIVE' LIMIT 1)
  WHERE tenant_id IS NULL;

UPDATE audit_logs
  SET tenant_id = (SELECT id FROM tenants WHERE code = 'TECHIVE' LIMIT 1)
  WHERE tenant_id IS NULL;
