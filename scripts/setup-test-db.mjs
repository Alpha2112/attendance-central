/* Creates the dedicated integration-test database (default attendance_test) in
 * the local Docker MySQL and grants the app user access. Idempotent and
 * non-destructive: CREATE ... IF NOT EXISTS + GRANT only; never drops anything.
 * Run with: pnpm db:test:setup
 *
 * Uses the docker-compose dev defaults; override with MYSQL_CONTAINER,
 * MYSQL_ROOT_PASSWORD, TEST_DB_DATABASE, DB_USERNAME. Local development only. */
import { spawnSync } from 'node:child_process';

const container = process.env.MYSQL_CONTAINER || 'attendance-mysql';
const rootPassword = process.env.MYSQL_ROOT_PASSWORD || 'root_password'; // compose dev default
const db = process.env.TEST_DB_DATABASE || 'attendance_test';
const user = process.env.DB_USERNAME || 'attendance_user';

if (!/^[A-Za-z0-9_]+_test$/.test(db)) {
  console.error(`Refusing: test database name "${db}" must be alphanumeric and end in "_test".`);
  process.exit(1);
}
if (!/^[A-Za-z0-9_]+$/.test(user)) {
  console.error(`Refusing: unexpected DB user name "${user}".`);
  process.exit(1);
}

const sql =
  `CREATE DATABASE IF NOT EXISTS \`${db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; ` +
  `GRANT ALL PRIVILEGES ON \`${db}\`.* TO '${user}'@'%'; FLUSH PRIVILEGES;`;

// Password goes via the container's environment, not the command line.
const r = spawnSync(
  'docker',
  ['exec', '-e', `MYSQL_PWD=${rootPassword}`, container, 'mysql', '-uroot', '-e', sql],
  { stdio: ['ignore', 'inherit', 'inherit'] },
);
if (r.status !== 0) {
  console.error(`Could not create "${db}" in container "${container}" (is it running?).`);
  process.exit(r.status ?? 1);
}
console.log(
  `Test database "${db}" is ready (user "${user}" granted). Integration tests now use it.`,
);
