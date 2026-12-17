/**
 * Live access matrix: tenant isolation + plan/billing checks against the REAL API
 * on the dedicated TEST database. Never touches the application database.
 *
 *   pnpm --filter @attendance/api qa:access-matrix
 *
 * Steps: guard the DB name → migrate + RBAC-seed the test DB → reset and seed the
 * QA tenants → start a throwaway API on QA_PORT (default 4100) pointed at the test
 * DB → run matrix.mjs → stop that API. Exit code 1 when any check fails.
 * See README.md.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDatabaseConfig } from '@attendance/config';
import { DatabaseClient, hashPassword } from '@attendance/database';
import { runMatrix } from './matrix.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const apiDir = path.resolve(here, '../..');
const dbPkgDir = path.resolve(apiDir, '../../packages/database');

// ── guards ────────────────────────────────────────────────────────────────
const base = loadDatabaseConfig(process.env);
const testDb = String(process.env['TEST_DB_DATABASE'] ?? 'attendance_test').trim();
if (!/^[A-Za-z0-9_]+_test$/.test(testDb)) {
  throw new Error(`Refusing: the test database name "${testDb}" must end in "_test".`);
}
if (testDb === base.DB_DATABASE) {
  throw new Error(`Refusing: "${testDb}" is the application database.`);
}
const port = Number(process.env['QA_PORT'] ?? 4100);
if (!Number.isInteger(port) || port === 4000) {
  throw new Error(`Refusing: QA_PORT ${port} (must not be the dev API port).`);
}

const portBusy = (p: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.createConnection({ port: p, host: '127.0.0.1' });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });
if (await portBusy(port)) {
  throw new Error(
    `Refusing: port ${port} is already in use — the checks must hit only the QA API.`,
  );
}

// One password per run for every QA account; never printed.
const password = `Qa#${randomBytes(12).toString('base64url')}`;
// The QA API trusts only workspace headers signed with this (as the dashboard
// proxy signs them); the matrix signs its requests the same way.
const proxySecret = randomBytes(32).toString('base64url');
const testEnv = { ...process.env, DB_DATABASE: testDb };

function runTsx(cwd: string, args: string[], env: NodeJS.ProcessEnv, label: string): void {
  const r = spawnSync(process.execPath, ['--import', 'tsx', ...args], { cwd, env, stdio: 'pipe' });
  if (r.status !== 0) {
    throw new Error(`${label} failed:\n${String(r.stderr).slice(-2000)}`);
  }
}

// ── 1. schema + RBAC on the test DB ──────────────────────────────────────
console.log(`test database: ${testDb}`);
runTsx(dbPkgDir, ['src/cli.ts', 'up'], testEnv, 'migrations');
runTsx(
  dbPkgDir,
  ['src/seeds/rbac.seed.ts'],
  {
    ...testEnv,
    SEED_SUPERADMIN_EMAIL: 'qa-super@qa.test',
    SEED_SUPERADMIN_PASSWORD: password,
    SEED_SUPERADMIN_FORCE_CHANGE: 'false',
  },
  'RBAC seed',
);

// ── 2. reset + seed the QA tenants ───────────────────────────────────────
const db = new DatabaseClient({ config: { ...base, DB_DATABASE: testDb } });
const q = (sql: string, params: unknown[] = []) => db.query(sql, params) as Promise<any>;

const QA_ORG = `o.code LIKE 'ORG-QA-%'`;
const RESET = [
  `DELETE da FROM delivery_attempts da JOIN integrations i ON i.id = da.integration_id JOIN organizations o ON o.id = i.organization_id WHERE ${QA_ORG}`,
  `DELETE e FROM outbox_events e JOIN organizations o ON o.id = e.organization_id WHERE ${QA_ORG}`,
  `DELETE a FROM attendance_logs a JOIN organizations o ON o.id = a.organization_id WHERE ${QA_ORG}`,
  `DELETE r FROM raw_punch_logs r JOIN devices d ON d.id = r.device_id JOIN organizations o ON o.id = d.organization_id WHERE ${QA_ORG}`,
  `DELETE m FROM device_employee_mappings m JOIN organizations o ON o.id = m.organization_id WHERE ${QA_ORG}`,
  `DELETE c FROM device_sync_checkpoints c JOIN devices d ON d.id = c.device_id JOIN organizations o ON o.id = d.organization_id WHERE ${QA_ORG}`,
  `DELETE j FROM sync_jobs j JOIN organizations o ON o.id = j.organization_id WHERE ${QA_ORG}`,
  `DELETE d FROM devices d JOIN organizations o ON o.id = d.organization_id WHERE ${QA_ORG}`,
  `DELETE s FROM integration_subscriptions s JOIN integrations i ON i.id = s.integration_id JOIN organizations o ON o.id = i.organization_id WHERE ${QA_ORG}`,
  `DELETE i FROM integrations i JOIN organizations o ON o.id = i.organization_id WHERE ${QA_ORG}`,
  `DELETE rp FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN organizations o ON o.id = r.organization_id WHERE ${QA_ORG}`,
  `DELETE ur FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN organizations o ON o.id = r.organization_id WHERE ${QA_ORG}`,
  `DELETE r FROM roles r JOIN organizations o ON o.id = r.organization_id WHERE ${QA_ORG}`,
  `DELETE ur FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE u.email LIKE 'qa-extra%@qa.test'`,
  `DELETE FROM users WHERE email LIKE 'qa-extra%@qa.test'`,
  `DELETE pr FROM plan_requests pr JOIN tenants t ON t.id = pr.tenant_id WHERE t.code LIKE 'QA-%'`,
  `DELETE iv FROM invoices iv JOIN tenants t ON t.id = iv.tenant_id WHERE t.code LIKE 'QA-%'`,
  `DELETE p FROM payments p JOIN tenants t ON t.id = p.tenant_id WHERE t.code LIKE 'QA-%'`,
  `UPDATE impersonation_sessions SET status = 'ENDED', ended_at = NOW(6) WHERE status = 'ACTIVE'`,
];
for (const sql of RESET) await q(sql);

const hash = await hashPassword(password);
await q(
  `UPDATE users SET password_hash = ?, status = 'ACTIVE', must_change_password = 0,
          mfa_secret_enc = NULL, mfa_pending_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
          mfa_recovery_hashes = NULL, mfa_failed_attempts = 0, mfa_locked_until = NULL, sessions_valid_after = NULL
    WHERE email = 'qa-super@qa.test'`,
  [hash],
);
const roleId = async (code: string) =>
  Number(
    (
      await q(`SELECT id FROM roles WHERE code = ? AND organization_id IS NULL AND is_system = 1`, [
        code,
      ])
    )[0].id,
  );
const planId = async (code: string) =>
  Number((await q(`SELECT id FROM plans WHERE code = ?`, [code]))[0].id);
const day = 864e5;

const ids: Record<
  string,
  { tenant: number; org: number; users: Record<string, number>; sub: string }
> = {};
for (const t of [
  { key: 'A', code: 'QA-ALPHA', sub: 'qa-alpha', plan: 'ENTERPRISE', expired: false },
  { key: 'B', code: 'QA-BETA', sub: 'qa-beta', plan: 'FREE', expired: false },
  { key: 'C', code: 'QA-GAMMA', sub: 'qa-gamma', plan: 'PRO', expired: true },
]) {
  let tenant = (await q(`SELECT id FROM tenants WHERE code = ?`, [t.code]))[0]?.id;
  if (tenant) await q(`UPDATE tenants SET mfa_policy = 'OFF' WHERE id = ?`, [tenant]);
  if (!tenant) {
    tenant = (
      await q(
        `INSERT INTO tenants (code, name, status, verification_status, subdomain, timezone) VALUES (?, ?, 'ACTIVE', 'VERIFIED', ?, 'UTC')`,
        [t.code, `QA ${t.key}`, t.sub],
      )
    ).insertId;
  }
  let org = (await q(`SELECT id FROM organizations WHERE code = ?`, [`ORG-${t.code}`]))[0]?.id;
  if (!org) {
    org = (
      await q(
        `INSERT INTO organizations (code, name, tenant_id, status) VALUES (?, ?, ?, 'ACTIVE')`,
        [`ORG-${t.code}`, `QA Org ${t.key}`, tenant],
      )
    ).insertId;
  }
  await q(`DELETE FROM subscriptions WHERE tenant_id = ?`, [tenant]);
  const now = Date.now();
  await q(
    `INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, current_period_start, current_period_end, grace_until)
     VALUES (?, ?, 'ACTIVE', 'MONTHLY', ?, ?, ?)`,
    t.expired
      ? [
          tenant,
          await planId(t.plan),
          new Date(now - 60 * day),
          new Date(now - 30 * day),
          new Date(now - 20 * day),
        ]
      : [tenant, await planId(t.plan), new Date(now - day), new Date(now + 30 * day), null],
  );
  const users: Record<string, number> = {};
  for (const [u, role] of [
    ['admin', 'TENANT_ADMIN'],
    ['viewer', 'VIEWER'],
  ] as const) {
    const email = `qa-${u}-${t.key.toLowerCase()}@qa.test`;
    let id = (await q(`SELECT id FROM users WHERE email = ?`, [email]))[0]?.id;
    if (!id) {
      id = (
        await q(
          `INSERT INTO users (organization_id, email, password_hash, full_name, status, email_verified_at, must_change_password)
         VALUES (?, ?, ?, ?, 'ACTIVE', NOW(6), 0)`,
          [org, email, hash, `QA ${u} ${t.key}`],
        )
      ).insertId;
      await q(`INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`, [id, await roleId(role)]);
    } else {
      await q(
        `UPDATE users SET password_hash = ?, status = 'ACTIVE', must_change_password = 0,
          mfa_secret_enc = NULL, mfa_pending_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
          mfa_recovery_hashes = NULL, mfa_failed_attempts = 0, mfa_locked_until = NULL, sessions_valid_after = NULL
        WHERE id = ?`,
        [hash, id],
      );
    }
    users[u] = Number(id);
  }
  ids[t.key] = { tenant: Number(tenant), org: Number(org), users, sub: t.sub };
}

// ── 3. throwaway API on the test DB ──────────────────────────────────────
let api: ChildProcess | null = null;
let apiLog = '';
const stopApi = () => {
  if (api && api.exitCode === null) api.kill();
};
process.on('exit', stopApi);

let exitCode = 1;
try {
  api = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: apiDir,
    env: {
      ...testEnv,
      PORT: String(port),
      PROXY_SHARED_SECRET: proxySecret,
      PLATFORM_MFA_REQUIRED: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const keep = (b: Buffer) => (apiLog = (apiLog + b.toString()).slice(-200_000));
  api.stdout?.on('data', keep);
  api.stderr?.on('data', keep);

  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  const deadline = Date.now() + 120_000;
  let ready = false;
  while (Date.now() < deadline && api.exitCode === null) {
    try {
      const r = await fetch(`${baseUrl}/health/ready`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!ready) throw new Error(`The QA API did not become ready.\n${apiLog.slice(-4000)}`);

  // ── 4. the checks ──────────────────────────────────────────────────────
  const results: Array<{
    section: string;
    name: string;
    status: number;
    ok: boolean;
    why: string;
    detail: string;
  }> = await runMatrix({
    base: baseUrl,
    password,
    ids,
    db,
    proxySecret,
    apiLog: () => apiLog,
  });

  let cur = '';
  for (const r of results) {
    if (r.section !== cur) {
      cur = r.section;
      console.log(`\n${cur}`);
    }
    console.log(
      `  ${r.ok ? 'PASS' : 'FAIL'}  ${String(r.status).padEnd(3)} ${r.name}${r.ok ? '' : `  ← ${r.why}  ${r.detail}`}`,
    );
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed, ${failed} failed`);
  exitCode = failed === 0 ? 0 : 1;
} finally {
  stopApi();
  await db.close();
}
process.exit(exitCode);
