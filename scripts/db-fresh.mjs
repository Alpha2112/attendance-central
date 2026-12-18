/* Rebuilds the LOCAL development database from scratch:
 *   1. (optional) backs it up      --backup  → backups/<db>-<timestamp>.sql
 *   2. drops and recreates it empty
 *   3. runs every migration, then the seeds (reference data + roles and the
 *      platform super admin)          --empty  stops after step 2
 *
 * DESTRUCTIVE: every row in the database is deleted. Local development only.
 * Refuses when NODE_ENV=production, when DB_HOST is not this machine, or for a
 * "_test" database. Asks you to type the database name to confirm; in a script
 * pass it instead: --confirm=<db name>.
 *
 * Run with: pnpm db:fresh            (or: pnpm db:fresh -- --backup)
 *
 * Reads DB_* and NODE_ENV from the environment, then .env. Uses the local
 * Docker MySQL container (MYSQL_CONTAINER, default attendance-mysql). */
import { spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** KEY=value lines of .env (no expansion); the real environment wins. */
function loadEnv() {
  const env = {};
  const file = path.join(root, '.env');
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return { ...env, ...process.env };
}

const env = loadEnv();
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const confirmArg = args.find((a) => a.startsWith('--confirm='))?.slice('--confirm='.length);

const nodeEnv = String(env.NODE_ENV || 'development').toLowerCase();
const host = String(env.DB_HOST || '127.0.0.1').toLowerCase();
const db = String(env.DB_DATABASE || 'attendance_db');
const user = String(env.DB_USERNAME || 'attendance_user');
const password = String(env.DB_PASSWORD || 'attendance_pass');
const container = String(env.MYSQL_CONTAINER || 'attendance-mysql');

function refuse(msg) {
  console.error(`Refusing: ${msg}`);
  process.exit(1);
}

// ── guards ───────────────────────────────────────────────────────────────────
if (nodeEnv === 'production') refuse('NODE_ENV is production.');
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  refuse(`DB_HOST "${host}" is not this machine — db:fresh only resets a local database.`);
}
if (!/^[A-Za-z0-9_]+$/.test(db)) refuse(`unexpected database name "${db}".`);
if (db.endsWith('_test')) {
  refuse(`"${db}" is a test database (the test runs manage it). Point DB_DATABASE at the dev database.`);
}
if (!/^[A-Za-z0-9_]+$/.test(user)) refuse(`unexpected DB user name "${user}".`);
if (!/^[A-Za-z0-9_.-]+$/.test(container)) refuse(`unexpected container name "${container}".`);

/** Runs mysql in the container; the password goes via its environment, not argv. */
function mysql(sql, database) {
  return spawnSync(
    'docker',
    ['exec', '-e', `MYSQL_PWD=${password}`, container, 'mysql', `-u${user}`, ...(database ? [database] : []), '-N', '-e', sql],
    { encoding: 'utf8' },
  );
}

const probe = mysql('SELECT 1');
if (probe.status !== 0) {
  refuse(`cannot reach MySQL in container "${container}" (is Docker running?). ${String(probe.stderr).trim()}`);
}
const counts = mysql(
  `SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${db}'`,
);
const tables = Number(String(counts.stdout).trim()) || 0;

// ── confirm ──────────────────────────────────────────────────────────────────
console.log(`\nThis DELETES every row in "${db}" (${tables} tables) on ${host} and rebuilds it.`);
let typed = confirmArg;
if (typed == null) {
  if (!process.stdin.isTTY) refuse('no terminal to confirm in — pass --confirm=<db name>.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  typed = (await rl.question(`Type the database name (${db}) to continue: `)).trim();
  rl.close();
}
if (typed !== db) refuse('the name did not match. Nothing was changed.');

// ── 1. backup (optional) ─────────────────────────────────────────────────────
if (flag('backup') && tables > 0) {
  const dir = path.join(root, 'backups');
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `${db}-${stamp}.sql`);
  const out = createWriteStream(file);
  const dump = spawnSync(
    'docker',
    ['exec', '-e', `MYSQL_PWD=${password}`, container, 'mysqldump', `-u${user}`, '--single-transaction', '--no-tablespaces', '--routines', db],
    { encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 },
  );
  if (dump.status !== 0) refuse(`backup failed, nothing was changed. ${String(dump.stderr).trim()}`);
  out.end(dump.stdout);
  await new Promise((r) => out.on('finish', r));
  console.log(`Backup: ${path.relative(root, file)}`);
}

// ── 2. drop + recreate ───────────────────────────────────────────────────────
const recreate = mysql(
  `DROP DATABASE IF EXISTS \`${db}\`; CREATE DATABASE \`${db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;`,
);
if (recreate.status !== 0) refuse(`could not recreate "${db}". ${String(recreate.stderr).trim()}`);
console.log(`"${db}" is empty.`);
if (flag('empty')) {
  console.log('Stopped (--empty). Next: pnpm migrate:up, pnpm seed, pnpm seed:rbac.');
  process.exit(0);
}

// ── 3. migrate + seed ────────────────────────────────────────────────────────
const steps = [
  ['migrations', ['run', 'migrate:up']],
  ['reference data', ['run', 'seed']],
  ['roles + platform super admin', ['run', 'seed:rbac']],
];
for (const [label, cmd] of steps) {
  console.log(`\n→ ${label}`);
  const r = spawnSync('pnpm', cmd, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) refuse(`${label} failed (exit ${r.status}). The database is partly built.`);
}

console.log(
  `\nDone: "${db}" rebuilt with all migrations and seeds.\n` +
    'Restart the API, and clear the site data for localhost:3001 / *.lvh.me:3001 in your browser.',
);
