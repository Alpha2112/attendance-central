-- ============================================================================
-- Enterprise Attendance Platform - Migration 033
-- Integrations: remember when the delivery target last changed.
--
-- Activating / re-enabling an integration requires a successful delivery as
-- proof the receiver accepts it. A success recorded against an OLD endpoint URL
-- or an OLD signing mode (auth_type) proves nothing about the new one, so the
-- check only counts attempts made after `delivery_config_changed_at` (and after
-- `signing_key_rotated_at`, migration 032). Set by IntegrationsService.update
-- when endpoint_url or auth_type actually changes.
--
-- Additive + backward compatible: nullable, no backfill (NULL = never changed,
-- so every past attempt still counts — exactly today's behaviour).
-- ============================================================================

ALTER TABLE integrations
  ADD COLUMN delivery_config_changed_at DATETIME(6) NULL AFTER signing_key_rotated_at;
