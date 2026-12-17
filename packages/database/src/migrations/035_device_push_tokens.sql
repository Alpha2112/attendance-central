-- ============================================================================
-- Enterprise Attendance Platform - Migration 035
-- Per-terminal push tokens for the public Hikvision push receiver.
--
-- The receiver used to attribute EVERY pushed event to organization 1's demo
-- terminal, whichever tenant's device sent it. Each terminal now pushes to its
-- own URL, /punches/push/hikvision/<token>; the token both identifies the
-- terminal (and so its tenant/organization) and authenticates the push. Only a
-- SHA-256 hash of the token is stored — the token is shown once when created.
--
-- Additive + backward compatible: nullable columns, no backfill (NULL = the
-- terminal has no push URL yet).
-- ============================================================================

ALTER TABLE devices
  ADD COLUMN push_token_hash CHAR(64) NULL AFTER secret_reference,
  ADD COLUMN push_token_created_at DATETIME(6) NULL AFTER push_token_hash,
  ADD UNIQUE KEY uq_devices_push_token_hash (push_token_hash);
