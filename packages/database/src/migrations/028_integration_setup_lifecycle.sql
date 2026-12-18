-- Guided-integration setup lifecycle (Phase 1 of the integration-experience rework).
--
-- A resumable, backend-owned status for the sender↔receiver setup wizard. It is
-- SEPARATE from `status` (which gates live delivery): `setup_status` tracks how far
-- the guided setup has progressed, while `status` stays the source of truth for
-- whether the outbox delivers (only 'ACTIVE' is delivered to).
--
-- Existing integrations are already live, so they backfill to 'ACTIVE' — no change
-- to their delivery behaviour.

ALTER TABLE integrations
  ADD COLUMN setup_status VARCHAR(40) NULL AFTER status,
  ADD COLUMN setup_updated_at DATETIME(6) NULL AFTER setup_status;

UPDATE integrations SET setup_status = 'ACTIVE' WHERE setup_status IS NULL;
