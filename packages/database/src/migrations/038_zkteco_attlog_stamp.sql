-- ============================================================================
-- Enterprise Attendance Platform - Migration 038
-- ZKTeco ADMS push bookmark.
--
-- A ZKTeco terminal in ADMS ("Cloud Server") mode asks the server, on every
-- connect, which attendance-log stamp it already has (ATTLOGStamp) and uploads
-- only what comes after it. The stamp of the last batch that was FULLY stored is
-- kept here, so a reconnect resumes where it stopped instead of re-uploading
-- the terminal's whole log. A batch with any unsaved row never advances it.
--
-- Additive + backward compatible: one nullable column, no backfill
-- (NULL = no stamp yet; the terminal then sends its log and pre-registration
-- history is skipped by the collection-start rule).
-- ============================================================================

ALTER TABLE device_sync_checkpoints
  ADD COLUMN zk_attlog_stamp BIGINT UNSIGNED NULL AFTER suprema_log_id;
