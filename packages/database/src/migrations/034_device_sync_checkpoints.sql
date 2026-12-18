-- ============================================================================
-- Enterprise Attendance Platform - Migration 034
-- Durable per-terminal sync checkpoints.
--
-- The pull poller (Hikvision serials) and the Suprema backlog drain resume from
-- the highest event already stored in raw_punch_logs. After a workspace purge
-- those rows are gone, so a restart would resume from 0: the terminal's whole
-- on-board buffer would be re-imported and its webhooks sent again. The purge
-- records the high-water marks here first; the resume point is the greater of
-- this checkpoint and what raw_punch_logs still holds.
--
-- Additive + backward compatible: new table, no backfill (no row = today's
-- behaviour, resume from raw_punch_logs only).
-- ============================================================================

CREATE TABLE IF NOT EXISTS device_sync_checkpoints (
  device_id BIGINT NOT NULL,
  hik_serial BIGINT UNSIGNED NULL,
  suprema_log_id BIGINT UNSIGNED NULL,
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (device_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
