-- Decouple the webhook signing key from the auto-increment integration id.
--
-- The signing keypair was derived from `integrations.id` (an auto-increment PK),
-- so deleting and re-creating an integration silently changed its key and broke
-- the receiver pairing. We add a stable, immutable `signing_key_ref` that the key
-- is derived from instead.
--
-- CRITICAL: existing rows backfill to CAST(id AS CHAR), which is byte-identical to
-- the old `webhook:ed25519:${id}` derivation input — so every already-registered
-- public key stays valid and no receiver re-pairing is needed. Only NEW rows get a
-- random, id-independent ref (assigned by the application on insert).

ALTER TABLE integrations
  ADD COLUMN signing_key_ref VARCHAR(64) NULL AFTER secret_reference;

UPDATE integrations SET signing_key_ref = CAST(id AS CHAR) WHERE signing_key_ref IS NULL;
