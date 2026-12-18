-- =============================================================================
-- ONE-TIME DATA FIX — undo the host-local-time shift in app-written DATETIMEs.
--
-- WHY: until 2026-12-16 the mysql2 pool used the driver default `timezone:
-- 'local'`. On this host (Windows, E. Africa Standard Time, UTC+3) every JS Date
-- the API wrote was stored as local time (+3 h), while values the DB stamps
-- itself (DEFAULT CURRENT_TIMESTAMP, NOW()) were UTC. The pool now runs in UTC
-- (packages/database/src/pool.ts), so the old app-written values must be shifted
-- back by 3 h, and terminal wall-clock columns restored to the terminal reading.
--
-- NOT A SCHEMA MIGRATION, ON PURPOSE: the shift depends on the timezone of the
-- host that wrote the data. A UTC host (Docker/prod) has nothing to fix — running
-- this there would corrupt correct data. Run it only on a DB written by a UTC+3
-- host, once, right after deploying the UTC pool. Pass the switch time:
--
--   SET @cutoff = '<UTC time the UTC pool went live>';  then source this file.
--
-- SAFETY:
--  - Every row is selected by evidence, not blindly: a column is shifted only
--    where it sits +3 h (±10 min) from a DB-stamped UTC column of the same row,
--    or (for always-app-written columns) for rows created before @cutoff.
--  - Every affected row's ORIGINAL values are copied into _tzfix_20261216_*
--    tables first. CREATE TABLE (not IF NOT EXISTS) makes a second run fail fast.
--  - All UPDATEs run in ONE transaction.
--
-- ROLLBACK: restore from the backup tables (UPDATE t JOIN backup USING (id) ...).
-- =============================================================================

SET @lo = 3*3600 - 600, @hi = 3*3600 + 600;
SET @hik_time = '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?(Z|[+-][0-9]{2}:?[0-9]{2})$';
SELECT IF(@cutoff IS NULL, 'ERROR: SET @cutoff first', CONCAT('cutoff = ', @cutoff)) AS preflight;
-- Abort (division by zero is an error only in strict mode, so use a failing cast
-- of a NULL into a NOT NULL temp table instead).
CREATE TEMPORARY TABLE _tzfix_guard (ok VARCHAR(40) NOT NULL);
INSERT INTO _tzfix_guard VALUES (@cutoff);
DROP TEMPORARY TABLE _tzfix_guard;

-- ---------------------------------------------------------------- backups
CREATE TABLE _tzfix_20261216_attendance AS
  SELECT a.id, a.event_date, a.punch_time, a.punch_time_utc, a.received_at,
         STR_TO_DATE(LEFT(JSON_UNQUOTE(JSON_EXTRACT(r.raw_payload,'$.time')),19), '%Y-%m-%dT%H:%i:%s') AS terminal_wall,
         JSON_UNQUOTE(JSON_EXTRACT(r.raw_payload,'$.time')) REGEXP @hik_time AS has_terminal_time
    FROM attendance_logs a LEFT JOIN raw_punch_logs r ON r.id = a.raw_log_id
   WHERE TIMESTAMPDIFF(SECOND, a.created_at, a.received_at) BETWEEN @lo AND @hi;

CREATE TABLE _tzfix_20261216_raw AS
  SELECT r.id, r.event_date, r.device_time,
         STR_TO_DATE(LEFT(JSON_UNQUOTE(JSON_EXTRACT(r.raw_payload,'$.time')),19), '%Y-%m-%dT%H:%i:%s') AS terminal_wall
    FROM raw_punch_logs r
   WHERE JSON_UNQUOTE(JSON_EXTRACT(r.raw_payload,'$.time')) REGEXP @hik_time
     AND r.device_time <> STR_TO_DATE(LEFT(JSON_UNQUOTE(JSON_EXTRACT(r.raw_payload,'$.time')),19), '%Y-%m-%dT%H:%i:%s');

CREATE TABLE _tzfix_20261216_devices AS
  SELECT id, last_seen_at FROM devices
   WHERE TIMESTAMPDIFF(SECOND, updated_at, last_seen_at) BETWEEN @lo AND @hi;

CREATE TABLE _tzfix_20261216_sync_jobs AS
  SELECT id, requested_at, started_at, completed_at,
         TIMESTAMPDIFF(SECOND, created_at, requested_at) BETWEEN @lo AND @hi AS fix_requested,
         TIMESTAMPDIFF(SECOND, created_at, started_at)   BETWEEN @lo AND @hi AS fix_started,
         TIMESTAMPDIFF(SECOND, updated_at, completed_at) BETWEEN @lo AND @hi AS fix_completed
    FROM sync_jobs
   WHERE TIMESTAMPDIFF(SECOND, created_at, requested_at) BETWEEN @lo AND @hi
      OR TIMESTAMPDIFF(SECOND, created_at, started_at)   BETWEEN @lo AND @hi
      OR TIMESTAMPDIFF(SECOND, updated_at, completed_at) BETWEEN @lo AND @hi;

CREATE TABLE _tzfix_20261216_user_tokens AS
  SELECT id, expires_at FROM user_tokens WHERE created_at < @cutoff;

CREATE TABLE _tzfix_20261216_activation_codes AS
  SELECT id, expires_at FROM activation_codes WHERE expires_at IS NOT NULL AND created_at < @cutoff;

CREATE TABLE _tzfix_20261216_subscriptions AS
  SELECT id, current_period_start, current_period_end FROM subscriptions
   WHERE TIMESTAMPDIFF(SECOND, updated_at, current_period_start) BETWEEN @lo AND @hi;

CREATE TABLE _tzfix_20261216_invoices AS
  SELECT id, period_start, period_end FROM invoices
   WHERE TIMESTAMPDIFF(SECOND, created_at, period_start) BETWEEN @lo AND @hi;

CREATE TABLE _tzfix_20261216_outbox AS
  SELECT id, available_at FROM outbox_events
   WHERE TIMESTAMPDIFF(SECOND, created_at, available_at) BETWEEN @lo AND @hi;

CREATE TABLE _tzfix_20261216_sync_checkpoints AS
  SELECT id, last_event_time FROM sync_checkpoints
   WHERE TIMESTAMPDIFF(SECOND, updated_at, last_event_time) BETWEEN @lo AND @hi;

-- ---------------------------------------------------------------- fix (atomic)
START TRANSACTION;

-- Punch rows: instant and receive time back to UTC; punch_time = the exact
-- terminal reading where the terminal reported one (Hikvision), else unchanged.
UPDATE attendance_logs a JOIN _tzfix_20261216_attendance b ON b.id = a.id AND b.event_date = a.event_date
   SET a.received_at    = b.received_at    - INTERVAL 3 HOUR,
       a.punch_time_utc = b.punch_time_utc - INTERVAL 3 HOUR,
       a.punch_time     = IF(b.has_terminal_time = 1 AND b.terminal_wall IS NOT NULL, b.terminal_wall, b.punch_time);

UPDATE raw_punch_logs r JOIN _tzfix_20261216_raw b ON b.id = r.id AND b.event_date = r.event_date
   SET r.device_time = b.terminal_wall;

UPDATE devices d JOIN _tzfix_20261216_devices b ON b.id = d.id
   SET d.last_seen_at = b.last_seen_at - INTERVAL 3 HOUR, d.updated_at = d.updated_at;

UPDATE sync_jobs s JOIN _tzfix_20261216_sync_jobs b ON b.id = s.id
   SET s.requested_at = IF(b.fix_requested = 1, b.requested_at - INTERVAL 3 HOUR, b.requested_at),
       s.started_at   = IF(b.fix_started   = 1, b.started_at   - INTERVAL 3 HOUR, b.started_at),
       s.completed_at = IF(b.fix_completed = 1, b.completed_at - INTERVAL 3 HOUR, b.completed_at),
       s.updated_at   = s.updated_at;

UPDATE user_tokens t JOIN _tzfix_20261216_user_tokens b ON b.id = t.id
   SET t.expires_at = b.expires_at - INTERVAL 3 HOUR;

UPDATE activation_codes c JOIN _tzfix_20261216_activation_codes b ON b.id = c.id
   SET c.expires_at = b.expires_at - INTERVAL 3 HOUR;

UPDATE subscriptions s JOIN _tzfix_20261216_subscriptions b ON b.id = s.id
   SET s.current_period_start = b.current_period_start - INTERVAL 3 HOUR,
       s.current_period_end   = IF(b.current_period_end IS NULL, NULL, b.current_period_end - INTERVAL 3 HOUR),
       s.updated_at           = s.updated_at;

UPDATE invoices i JOIN _tzfix_20261216_invoices b ON b.id = i.id
   SET i.period_start = b.period_start - INTERVAL 3 HOUR,
       i.period_end   = IF(b.period_end IS NULL, NULL, b.period_end - INTERVAL 3 HOUR);

UPDATE outbox_events o JOIN _tzfix_20261216_outbox b ON b.id = o.id
   SET o.available_at = b.available_at - INTERVAL 3 HOUR;

UPDATE sync_checkpoints c JOIN _tzfix_20261216_sync_checkpoints b ON b.id = c.id
   SET c.last_event_time = b.last_event_time - INTERVAL 3 HOUR, c.updated_at = c.updated_at;

COMMIT;

SELECT 'attendance' t, COUNT(*) n FROM _tzfix_20261216_attendance
UNION ALL SELECT 'raw', COUNT(*) FROM _tzfix_20261216_raw
UNION ALL SELECT 'devices', COUNT(*) FROM _tzfix_20261216_devices
UNION ALL SELECT 'sync_jobs', COUNT(*) FROM _tzfix_20261216_sync_jobs
UNION ALL SELECT 'user_tokens', COUNT(*) FROM _tzfix_20261216_user_tokens
UNION ALL SELECT 'activation_codes', COUNT(*) FROM _tzfix_20261216_activation_codes
UNION ALL SELECT 'subscriptions', COUNT(*) FROM _tzfix_20261216_subscriptions
UNION ALL SELECT 'invoices', COUNT(*) FROM _tzfix_20261216_invoices
UNION ALL SELECT 'outbox', COUNT(*) FROM _tzfix_20261216_outbox
UNION ALL SELECT 'sync_checkpoints', COUNT(*) FROM _tzfix_20261216_sync_checkpoints;
