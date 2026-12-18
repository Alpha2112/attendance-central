-- 030: Delivery/outbox hardening (DB-2 + REL-C).
--
-- DB-2: the recovery views group delivery_attempts by (outbox_event_id,
-- integration_id) and take MAX(id) as "latest attempt", and the detail/redeliver
-- paths look up attempts by (outbox_event_id[, integration_id]). The only index
-- today is idx_deliv_outbox(outbox_event_id), so the grouping/latest-row lookup is
-- not index-optimal. Add a composite that covers the GROUP BY key plus the id used
-- for the latest-attempt resolution.
--
-- REL-C: an outbox event that keeps throwing an INFRASTRUCTURE error during
-- dispatch (permanently unparseable payload, persistent subscriber-lookup failure)
-- was left PENDING and retried forever — a poison pill. Add a dedicated counter the
-- dispatcher increments on each such error so it can route the event to FAILED/DLQ
-- after a cap, WITHOUT inflating attempt_count (which drives the webhook retry
-- number). Backward-compatible: defaults to 0 for every existing row.
ALTER TABLE delivery_attempts
  ADD INDEX idx_deliv_latest (outbox_event_id, integration_id, id);

ALTER TABLE outbox_events
  ADD COLUMN dispatch_error_count INT NOT NULL DEFAULT 0 AFTER attempt_count;

-- REL-D: retention pruning deletes delivered rows by (status='PUBLISHED',
-- published_at < cutoff). Index that predicate so the maintenance job seeks the
-- old-published range instead of scanning the whole table.
ALTER TABLE outbox_events
  ADD INDEX idx_outbox_status_published (status, published_at);
