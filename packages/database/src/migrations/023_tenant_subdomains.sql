-- ============================================================================
-- Enterprise Attendance Platform - Migration 023
-- Tenant Workspaces Phase A — subdomain foundation.
--
-- Additive. Adds a unique `subdomain` (the tenant's vanity workspace host label)
-- and a reserved, future-ready `custom_domain` to the existing `tenants` table.
-- Isolation stays shared-DB / row-level on tenant_id (unchanged); the subdomain
-- is only an identity/routing label, never a new database or shard.
--
-- Existing tenants are backfilled from their already-unique `code` (slugified,
-- lower-cased). Because `code` is UNIQUE under a case-insensitive collation, the
-- slug is effectively unique; the UNIQUE index is added after the backfill.
-- ============================================================================

ALTER TABLE tenants ADD COLUMN subdomain VARCHAR(63) NULL;

ALTER TABLE tenants ADD COLUMN custom_domain VARCHAR(255) NULL;

UPDATE tenants
   SET subdomain = LEFT(
         TRIM(BOTH '-' FROM
           LOWER(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(code), ' ', '-'), '_', '-'), '.', '-'), '/', '-'))
         ), 63)
 WHERE subdomain IS NULL OR subdomain = '';

ALTER TABLE tenants ADD UNIQUE INDEX uq_tenant_subdomain (subdomain);

ALTER TABLE tenants ADD UNIQUE INDEX uq_tenant_custom_domain (custom_domain);
