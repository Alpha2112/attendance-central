-- ============================================================================
-- Enterprise Attendance Platform - Migration 032
-- Integrations: remember when the signing key was last rotated.
--
-- Re-enabling a DISABLED integration requires a successful delivery as proof
-- the receiver accepts our signatures. After a key rotation, deliveries signed
-- with the OLD key prove nothing, so the check only counts attempts made after
-- `signing_key_rotated_at`. Set by IntegrationsService.rotateKey.
--
-- Additive + backward compatible: nullable, no backfill (NULL = never rotated,
-- so every past attempt still counts — exactly today's behaviour).
-- ============================================================================

ALTER TABLE integrations
  ADD COLUMN signing_key_rotated_at DATETIME(6) NULL AFTER signing_key_ref;
