-- 029: Multi-instance outbox dispatch exclusivity (REL-A / ADR-010).
--
-- With >1 dispatcher instance (k8s runs the API at replicas: 3, and each pod runs
-- the outbox poller) two pollers could select the same PENDING rows and double-send.
-- This adds a per-instance CLAIM: a batch is atomically marked status='CLAIMED' with
-- a unique claim_token + claimed_at before processing; finalize clears it; a reaper
-- returns claims older than a visibility timeout back to PENDING (crashed instance).
--
-- Backward-compatible: both columns are NULL for existing rows (which are PENDING/
-- PUBLISHED/FAILED and unaffected). No data is rewritten.
ALTER TABLE outbox_events
  ADD COLUMN claim_token VARCHAR(64) NULL AFTER status,
  ADD COLUMN claimed_at DATETIME(6) NULL AFTER claim_token,
  ADD INDEX idx_outbox_claim_token (claim_token),
  ADD INDEX idx_outbox_status_claimed (status, claimed_at);
