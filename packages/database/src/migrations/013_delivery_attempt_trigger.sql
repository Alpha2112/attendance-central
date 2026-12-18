-- 013: Distinguish automatic vs manually-recovered webhook deliveries, and record
-- who triggered a manual resend — the audit trail for the Punch Log Recovery feature.
-- Nullable/defaulted so every existing delivery_attempts row is treated as AUTOMATIC
-- (the only path that existed before), i.e. fully backward-compatible.
ALTER TABLE delivery_attempts
  ADD COLUMN trigger_source VARCHAR(20) NOT NULL DEFAULT 'AUTOMATIC' AFTER status,
  ADD COLUMN actor VARCHAR(100) NULL AFTER trigger_source;
