/**
 * Account security events shown in the notification bell (migration 046).
 * Plain functions over the DB so password/two-step code in other modules can
 * record events without a module dependency. Recording is best effort: it
 * never blocks or fails the security action itself.
 */

export type SecurityNoticeKind =
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_RESET'
  | 'ADMIN_PASSWORD_RESET'
  | 'MFA_ENABLED'
  | 'MFA_AUTHENTICATOR_REPLACED'
  | 'MFA_RECOVERY_CODES_REGENERATED'
  | 'MFA_RECOVERY_CODE_USED'
  | 'MFA_DISABLED'
  | 'MFA_RESET'
  | 'MFA_LOCKED';

/** Bell titles (server-owned, so a client cannot inject text). */
export const SECURITY_NOTICE_TITLES: Record<SecurityNoticeKind, string> = {
  PASSWORD_CHANGED: 'Your password was changed',
  PASSWORD_RESET: 'Your password was reset',
  ADMIN_PASSWORD_RESET: 'An administrator reset your password',
  MFA_ENABLED: 'Two-step sign-in was turned on',
  MFA_AUTHENTICATOR_REPLACED: 'Your authenticator app was replaced',
  MFA_RECOVERY_CODES_REGENERATED: 'New recovery codes were generated',
  MFA_RECOVERY_CODE_USED: 'A recovery code was used',
  MFA_DISABLED: 'Two-step sign-in was turned off',
  MFA_RESET: 'An administrator reset your two-step sign-in',
  MFA_LOCKED: 'Two-step sign-in was locked after wrong codes',
};

/** Events older than this are removed by the daily cleanup. */
export const SECURITY_NOTICE_RETENTION_DAYS = 90;

interface Queryable {
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

export interface RecordNoticeInput {
  userId: number;
  kind: SecurityNoticeKind;
  detail?: string | null;
  /** Where the change came from. Omitted for administrator actions. */
  ip?: string | null;
  userAgent?: string | null;
  byAdmin?: boolean;
  /** The sign-in that made the change (auth_sessions root id), if any. */
  actorFamilyId?: number | null;
}

export async function recordSecurityNotice(db: Queryable, n: RecordNoticeInput): Promise<void> {
  try {
    await db.query(
      `INSERT INTO security_notices
         (user_id, kind, detail, ip_address, user_agent, by_admin, actor_family_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        n.userId,
        n.kind,
        n.detail ? String(n.detail).slice(0, 300) : null,
        n.byAdmin ? null : n.ip ? String(n.ip).slice(0, 64) : null,
        n.byAdmin ? null : n.userAgent ? String(n.userAgent).slice(0, 255) : null,
        n.byAdmin ? 1 : 0,
        n.actorFamilyId ?? null,
      ],
    );
  } catch {
    /* the bell is a convenience; the change itself already happened + is audited */
  }
}

export interface SecurityNoticeRow {
  id: number;
  kind: SecurityNoticeKind;
  title: string;
  detail: string | null;
  ip: string | null;
  userAgent: string | null;
  byAdmin: boolean;
  actorFamilyId: number | null;
  at: string;
}

export async function listSecurityNotices(
  db: Queryable,
  userId: number,
  limit = 20,
): Promise<SecurityNoticeRow[]> {
  const rows = (await db.query(
    `SELECT id, kind, detail, ip_address, user_agent, by_admin, actor_family_id, created_at
       FROM security_notices
      WHERE user_id = ?
      ORDER BY id DESC
      LIMIT ${Math.max(1, Math.min(100, Math.floor(limit)))}`,
    [userId],
  )) as Array<{
    id: number;
    kind: string;
    detail: string | null;
    ip_address: string | null;
    user_agent: string | null;
    by_admin: number | boolean;
    actor_family_id: number | null;
    created_at: Date | string;
  }>;
  return rows
    .filter((r) => r.kind in SECURITY_NOTICE_TITLES) // unknown kinds are never shown
    .map((r) => ({
      id: Number(r.id),
      kind: r.kind as SecurityNoticeKind,
      title: SECURITY_NOTICE_TITLES[r.kind as SecurityNoticeKind],
      detail: r.detail ?? null,
      ip: r.ip_address ?? null,
      userAgent: r.user_agent ?? null,
      byAdmin: Boolean(Number(r.by_admin)),
      actorFamilyId: r.actor_family_id != null ? Number(r.actor_family_id) : null,
      at: new Date(r.created_at).toISOString(),
    }));
}

/**
 * A change that re-issues the session (two-step on/off/replaced) moves the
 * browser to a new sign-in; its events follow it, so they stay "read" there.
 */
export async function adoptSecurityNotices(
  db: Queryable,
  userId: number,
  fromFamilyId: number,
  toFamilyId: number,
): Promise<void> {
  try {
    await db.query(
      'UPDATE security_notices SET actor_family_id = ? WHERE user_id = ? AND actor_family_id = ?',
      [toFamilyId, userId, fromFamilyId],
    );
  } catch {
    /* best effort */
  }
}

export async function purgeOldSecurityNotices(db: Queryable, batch = 5000): Promise<number> {
  const res = (await db.query(
    `DELETE FROM security_notices
      WHERE created_at < (NOW(6) - INTERVAL ${SECURITY_NOTICE_RETENTION_DAYS} DAY) LIMIT ${Number(batch)}`,
  )) as { affectedRows?: number };
  return Number(res?.affectedRows ?? 0);
}
