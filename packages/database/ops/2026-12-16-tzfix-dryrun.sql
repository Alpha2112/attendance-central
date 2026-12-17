-- DRY RUN for 2026-12-16-tzfix.sql: counts only, changes nothing.
SET @lo = 3*3600 - 600, @hi = 3*3600 + 600;  -- "+3 h" written by local-time driver, ±10 min
SET @hik_time = '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?(Z|[+-][0-9]{2}:?[0-9]{2})$';
SELECT 'attendance_logs (received/punch_time_utc -3h)' what, COUNT(*) n FROM attendance_logs WHERE TIMESTAMPDIFF(SECOND, created_at, received_at) BETWEEN @lo AND @hi
UNION ALL SELECT 'attendance_logs punch_time := terminal reading', COUNT(*) FROM attendance_logs a JOIN raw_punch_logs r ON r.id = a.raw_log_id
  WHERE TIMESTAMPDIFF(SECOND, a.created_at, a.received_at) BETWEEN @lo AND @hi AND JSON_UNQUOTE(JSON_EXTRACT(r.raw_payload,'$.time')) REGEXP @hik_time
    AND a.punch_time <> STR_TO_DATE(LEFT(JSON_UNQUOTE(JSON_EXTRACT(r.raw_payload,'$.time')),19), '%Y-%m-%dT%H:%i:%s')
UNION ALL SELECT 'raw_punch_logs device_time := terminal reading', COUNT(*) FROM raw_punch_logs r WHERE JSON_UNQUOTE(JSON_EXTRACT(r.raw_payload,'$.time')) REGEXP @hik_time
    AND r.device_time <> STR_TO_DATE(LEFT(JSON_UNQUOTE(JSON_EXTRACT(r.raw_payload,'$.time')),19), '%Y-%m-%dT%H:%i:%s')
UNION ALL SELECT 'devices.last_seen_at', COUNT(*) FROM devices WHERE TIMESTAMPDIFF(SECOND, updated_at, last_seen_at) BETWEEN @lo AND @hi
UNION ALL SELECT 'sync_jobs.requested_at', COUNT(*) FROM sync_jobs WHERE TIMESTAMPDIFF(SECOND, created_at, requested_at) BETWEEN @lo AND @hi
UNION ALL SELECT 'sync_jobs.started_at', COUNT(*) FROM sync_jobs WHERE TIMESTAMPDIFF(SECOND, created_at, started_at) BETWEEN @lo AND @hi
UNION ALL SELECT 'sync_jobs.completed_at', COUNT(*) FROM sync_jobs WHERE TIMESTAMPDIFF(SECOND, updated_at, completed_at) BETWEEN @lo AND @hi
UNION ALL SELECT 'user_tokens.expires_at (all, JS-written)', COUNT(*) FROM user_tokens
UNION ALL SELECT 'activation_codes.expires_at (all, JS-written)', COUNT(*) FROM activation_codes WHERE expires_at IS NOT NULL
UNION ALL SELECT 'subscriptions current_period_*', COUNT(*) FROM subscriptions WHERE TIMESTAMPDIFF(SECOND, updated_at, current_period_start) BETWEEN @lo AND @hi
UNION ALL SELECT 'invoices period_*', COUNT(*) FROM invoices WHERE TIMESTAMPDIFF(SECOND, created_at, period_start) BETWEEN @lo AND @hi
UNION ALL SELECT 'outbox_events.available_at', COUNT(*) FROM outbox_events WHERE TIMESTAMPDIFF(SECOND, created_at, available_at) BETWEEN @lo AND @hi
UNION ALL SELECT 'sync_checkpoints.last_event_time', COUNT(*) FROM sync_checkpoints WHERE TIMESTAMPDIFF(SECOND, updated_at, last_event_time) BETWEEN @lo AND @hi
UNION ALL SELECT 'attendance_logs NOT touched (other offsets)', COUNT(*) FROM attendance_logs WHERE received_at IS NOT NULL AND TIMESTAMPDIFF(SECOND, created_at, received_at) NOT BETWEEN @lo AND @hi;
