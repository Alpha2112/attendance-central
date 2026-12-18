-- Runs once, when the MySQL container initialises a FRESH data volume
-- (docker-entrypoint-initdb.d). Creates the dedicated database used by the
-- write-heavy integration tests so they never touch attendance_db.
-- For an existing volume run instead:  pnpm db:test:setup
CREATE DATABASE IF NOT EXISTS attendance_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
GRANT ALL PRIVILEGES ON attendance_test.* TO 'attendance_user'@'%';
FLUSH PRIVILEGES;
