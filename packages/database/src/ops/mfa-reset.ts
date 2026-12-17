/**
 * Operator tool: reset a user's two-step verification (lost phone + no recovery
 * codes left). Run by someone with database access, never exposed over HTTP:
 *
 *   pnpm --filter @attendance/database mfa:reset <email> --reason "<why>"
 *
 * Clears the authenticator secret, recovery codes, replay marker and lockout,
 * signs the user out everywhere, cancels pending sign-in challenges, and writes
 * an MFA_RESET audit entry. On their
 * next sign-in the user must set up an authenticator again (the password step
 * still applies). Verify the person's identity out of band before running it.
 */
import { loadDatabaseConfig } from '@attendance/config';
import { createLogger } from '@attendance/logging';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { DatabaseClient } from '../pool.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const email = (args.find((a) => !a.startsWith('--')) || '').trim().toLowerCase();
  const reasonIdx = args.indexOf('--reason');
  const reason = reasonIdx >= 0 ? (args[reasonIdx + 1] || '').trim() : '';
  if (!email || !reason) {
    console.error('Usage: mfa:reset <email> --reason "<why the reset is needed>"');
    process.exit(2);
  }

  const config = loadDatabaseConfig();
  const logger = createLogger({ serviceName: 'mfa-reset', level: 'warn' });
  const db = new DatabaseClient({ config, logger });
  try {
    const rows = await db.query<RowDataPacket[]>(
      'SELECT id, full_name, mfa_enabled_at FROM users WHERE email = ? LIMIT 1',
      [email],
    );
    const user = rows[0] as { id: number; full_name: string; mfa_enabled_at: Date | null } | undefined;
    if (!user) {
      console.error('No user with that email.');
      process.exitCode = 1;
      return;
    }
    await db.query<ResultSetHeader>(
      `UPDATE users SET mfa_secret_enc = NULL, mfa_pending_secret_enc = NULL, mfa_enabled_at = NULL,
              mfa_last_step = NULL, mfa_recovery_hashes = NULL, mfa_failed_attempts = 0,
              mfa_locked_until = NULL, sessions_valid_after = ?
        WHERE id = ?`,
      [new Date(), user.id],
    );
    await db.query<ResultSetHeader>(
      `UPDATE user_tokens SET used_at = NOW(6)
        WHERE user_id = ? AND type IN ('MFA_CHALLENGE', 'AUTH_HANDOFF') AND used_at IS NULL`,
      [user.id],
    );
    const operator = process.env.USERNAME || process.env.USER || 'operator';
    await db.query<ResultSetHeader>(
      `INSERT INTO audit_logs (actor_type, actor_id, actor_name, action, module, description,
              resource_type, resource_id, status)
       VALUES ('SYSTEM', ?, ?, 'MFA_RESET', 'Authentication', ?, 'user', ?, 'SUCCESS')`,
      [
        `cli:${operator}`,
        `Operator CLI (${operator})`,
        `Two-step verification reset for "${email}" — reason: ${reason.slice(0, 300)}`,
        String(user.id),
      ],
    );
    console.log(
      `Two-step verification reset for user #${user.id}${
        user.mfa_enabled_at ? '' : ' (it was not set up)'
      }. They will set up an authenticator on their next sign-in.`,
    );
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
