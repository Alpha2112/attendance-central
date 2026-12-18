import { Inject, Injectable } from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';
import { randomBytes } from 'node:crypto';
import { purgeOldSecurityNotices } from './security-notices.js';
import { revokeTrustedDevices } from './trusted-devices.js';

/**
 * Server-side session records (migration 043). Every token carries a `sid`
 * that must match a live row, so signing out really ends a session.
 *
 * Sessions are grouped by sign-in ("family"): the first session of a sign-in is
 * the root (family_id NULL); a workspace session minted by a handoff points at
 * that root. Signing out ends the whole family — the central sign-in host and
 * every workspace it opened — but not the user's other sign-ins (devices).
 */

export type RevokeReason =
  | 'LOGOUT'
  | 'LOGOUT_ALL'
  | 'LOGOUT_OTHERS'
  | 'ENDED_BY_USER'
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_RESET'
  | 'ADMIN_PASSWORD_RESET'
  | 'MFA_CHANGED';

export interface LiveSession {
  id: number;
  sid: string;
  /** Root session id of this sign-in (the row's own id when it is the root). */
  familyId: number;
  /** When this session ends unless renewed (set by create / renew). */
  expiresAt?: Date;
}

/** A renewed session: its new end, and the latest it can ever be renewed to. */
export interface RenewedSession {
  expiresAt: Date;
  /** Sign-in time + the maximum lifetime: a full sign-in is needed after it. */
  maxExpiresAt: Date;
}

/** One sign-in (a family of sessions) as shown on the "Your sessions" page. */
export interface SignInSummary {
  /** Root session id; used to end this sign-in. */
  id: number;
  ip: string | null;
  userAgent: string | null;
  mfa: boolean;
  /** Signed in from a device this account had not used before. */
  newDevice: boolean;
  signedInAt: string;
  lastSeenAt: string;
  expiresAt: string;
  /** Workspaces this sign-in has opened (e.g. "tenant:acme"), newest first. */
  workspaces: string[];
}

/**
 * A device fingerprint for the new-sign-in notice: the User-Agent with version
 * numbers removed, so a browser update is not a "new device". Not a security
 * control (a User-Agent is the client's own claim) — only decides whether to
 * tell the owner about a sign-in.
 */
export function deviceKey(userAgent: string | null | undefined): string {
  return String(userAgent ?? '')
    .toLowerCase()
    .replace(/\d+([._]\d+)*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** first = no earlier sign-in on record; known = seen this device; new = not. */
export type DeviceHistory = 'first' | 'known' | 'new';

const iso = (v: Date | string | null | undefined): string =>
  v == null ? '' : new Date(v).toISOString();

/** A new-device sign-in, as listed in the notification bell. */
export interface NewDeviceSignIn {
  /** Root session id of that sign-in. */
  id: number;
  ip: string | null;
  userAgent: string | null;
  at: string;
  /** The sign-in is still live (not signed out, not expired). */
  active: boolean;
}

/** How often last_seen_at is refreshed for an active session (ms). */
const LAST_SEEN_EVERY_MS = 60_000;
/** Expired rows are kept this long (for audit/support) before cleanup. */
export const SESSION_RETENTION_DAYS = 7;

interface Queryable {
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

/**
 * Ends every live session of a user (optionally sparing one sign-in) and
 * forgets all of the user's remembered devices. Exported
 * as a plain function so password-reset paths outside the auth module can use
 * it without a module dependency.
 */
export async function revokeUserSessions(
  db: Queryable,
  userId: number,
  reason: RevokeReason,
  exceptFamilyId?: number | null,
): Promise<number> {
  const params: unknown[] = [reason, userId];
  let spare = '';
  if (exceptFamilyId) {
    spare = ' AND id <> ? AND (family_id IS NULL OR family_id <> ?)';
    params.push(exceptFamilyId, exceptFamilyId);
  }
  const res = (await db.query(
    `UPDATE auth_sessions SET revoked_at = NOW(6), revoked_reason = ?
      WHERE user_id = ? AND revoked_at IS NULL${spare}`,
    params,
  )) as { affectedRows?: number };
  // Remembered devices end with the sessions (even the spared sign-in's
  // device), so a trust never outlives a password / two-step change.
  await revokeTrustedDevices(db, userId, reason);
  return Number(res?.affectedRows ?? 0);
}

@Injectable()
export class SessionsService {
  constructor(@Inject(DatabaseClient) private readonly db: DatabaseClient) {}

  /**
   * Records a new session and returns its id. `familyId` joins an existing
   * sign-in (handoff); it must be a live root of the same user, otherwise
   * null is returned and no session is created (fails closed).
   */
  public async create(input: {
    userId: number;
    expiresInSeconds: number;
    /**
     * A session never outlives its sign-in by more than this: a workspace
     * session joining a sign-in ends no later than the sign-in's start + this.
     */
    maxLifetimeSeconds?: number;
    familyId?: number | null;
    workspace?: string | null;
    mfa?: boolean;
    ip?: string | null;
    userAgent?: string | null;
    newDevice?: boolean;
  }): Promise<LiveSession | null> {
    let familyId: number | null = null;
    let expiresMs = Date.now() + input.expiresInSeconds * 1000;
    if (input.familyId) {
      const rows = (await this.db.query(
        `SELECT id, created_at FROM auth_sessions
          WHERE id = ? AND user_id = ? AND family_id IS NULL
            AND revoked_at IS NULL AND expires_at > NOW(6) LIMIT 1`,
        [input.familyId, input.userId],
      )) as Array<{ id: number; created_at?: Date | string | null }>;
      if (!rows[0]) return null; // the sign-in it came from has ended
      familyId = Number(rows[0].id);
      const signedIn = rows[0].created_at ? new Date(rows[0].created_at).getTime() : NaN;
      if (input.maxLifetimeSeconds && Number.isFinite(signedIn)) {
        const cap = signedIn + input.maxLifetimeSeconds * 1000;
        if (cap <= Date.now()) return null; // the sign-in reached its maximum
        expiresMs = Math.min(expiresMs, cap);
      }
    }
    const sid = randomBytes(16).toString('base64url'); // 22 chars
    const expiresAt = new Date(expiresMs);
    const res = (await this.db.query(
      `INSERT INTO auth_sessions
         (sid, family_id, user_id, workspace, mfa, ip_address, user_agent, new_device, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sid,
        familyId,
        input.userId,
        input.workspace ?? null,
        input.mfa ? 1 : 0,
        input.ip ? String(input.ip).slice(0, 64) : null,
        input.userAgent ? String(input.userAgent).slice(0, 255) : null,
        input.newDevice ? 1 : 0,
        expiresAt,
      ],
    )) as { insertId?: number };
    const id = Number(res?.insertId);
    return { id, sid, familyId: familyId ?? id, expiresAt };
  }

  /**
   * Sliding renewal: a live session (and its sign-in root, so workspace
   * switches keep working) now ends `idleSeconds` from now — but never later
   * than the sign-in's start + `maxLifetimeSeconds`. Never shortens, never
   * revives an ended or expired session. Null when the session is not live or
   * the sign-in reached its maximum.
   */
  public async renew(
    sid: string,
    userId: number,
    idleSeconds: number,
    maxLifetimeSeconds: number,
  ): Promise<RenewedSession | null> {
    if (!sid || typeof sid !== 'string' || sid.length > 32) return null;
    const rows = (await this.db.query(
      `SELECT s.id, s.family_id, COALESCE(r.created_at, s.created_at) AS signed_in_at
         FROM auth_sessions s
         LEFT JOIN auth_sessions r ON r.id = s.family_id AND r.user_id = s.user_id
        WHERE s.sid = ? AND s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > NOW(6)
        LIMIT 1`,
      [sid, userId],
    )) as Array<{ id: number; family_id: number | null; signed_in_at: Date | string }>;
    const row = rows[0];
    if (!row) return null;
    const maxExpiresAt = new Date(
      new Date(row.signed_in_at).getTime() + maxLifetimeSeconds * 1000,
    );
    const expiresAt = new Date(Math.min(Date.now() + idleSeconds * 1000, maxExpiresAt.getTime()));
    if (expiresAt.getTime() <= Date.now()) return null;
    const ids = row.family_id != null ? [Number(row.id), Number(row.family_id)] : [Number(row.id)];
    await this.db.query(
      `UPDATE auth_sessions SET expires_at = GREATEST(expires_at, ?), last_seen_at = NOW(6)
        WHERE user_id = ? AND revoked_at IS NULL AND expires_at > NOW(6)
          AND id IN (${ids.map(() => '?').join(', ')})`,
      [expiresAt, userId, ...ids],
    );
    return { expiresAt, maxExpiresAt };
  }

  /**
   * The live session for a token's `sid` and user, or null when it is unknown,
   * signed out, expired or belongs to someone else. Refreshes last_seen_at at
   * most once a minute (best effort, never blocks the request).
   */
  public async validate(sid: string, userId: number): Promise<LiveSession | null> {
    if (!sid || typeof sid !== 'string' || sid.length > 32) return null;
    const rows = (await this.db.query(
      `SELECT id, family_id, user_id, revoked_at, expires_at, last_seen_at
         FROM auth_sessions WHERE sid = ? LIMIT 1`,
      [sid],
    )) as Array<{
      id: number;
      family_id: number | null;
      user_id: number;
      revoked_at: Date | string | null;
      expires_at: Date | string;
      last_seen_at: Date | string | null;
    }>;
    const row = rows[0];
    if (!row || Number(row.user_id) !== Number(userId) || row.revoked_at) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) return null;
    const seen = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
    if (Date.now() - seen > LAST_SEEN_EVERY_MS) {
      void Promise.resolve(
        this.db.query('UPDATE auth_sessions SET last_seen_at = NOW(6) WHERE id = ?', [row.id]),
      ).catch(() => undefined);
    }
    const id = Number(row.id);
    return { id, sid, familyId: row.family_id != null ? Number(row.family_id) : id };
  }

  /**
   * Has this account signed in from this device before? Looks at the user's
   * recent session rows (live, ended and recently expired — rows are kept
   * SESSION_RETENTION_DAYS after expiry). Must be called before the new
   * session is created.
   */
  public async deviceHistory(userId: number, userAgent: string | null): Promise<DeviceHistory> {
    const rows = (await this.db.query(
      'SELECT user_agent FROM auth_sessions WHERE user_id = ? ORDER BY id DESC LIMIT 200',
      [userId],
    )) as Array<{ user_agent: string | null }>;
    if (!rows.length) return 'first';
    const key = deviceKey(userAgent);
    return rows.some((r) => deviceKey(r.user_agent) === key) ? 'known' : 'new';
  }

  /** Signs out one sign-in: the root session and every session minted from it. */
  public async revokeFamily(
    familyId: number,
    userId: number,
    reason: RevokeReason,
  ): Promise<number> {
    const res = (await this.db.query(
      `UPDATE auth_sessions SET revoked_at = NOW(6), revoked_reason = ?
        WHERE user_id = ? AND revoked_at IS NULL AND (id = ? OR family_id = ?)`,
      [reason, userId, familyId, familyId],
    )) as { affectedRows?: number };
    return Number(res?.affectedRows ?? 0);
  }

  /**
   * The user's live sign-ins, most recently active first. Only rows of this
   * user are read, so another user's sessions can never appear.
   */
  public async listSignIns(userId: number): Promise<SignInSummary[]> {
    const rows = (await this.db.query(
      `SELECT id, family_id, workspace, mfa, new_device, ip_address, user_agent,
              created_at, last_seen_at, expires_at
         FROM auth_sessions
        WHERE user_id = ? AND revoked_at IS NULL AND expires_at > NOW(6)
        ORDER BY id DESC
        LIMIT 500`,
      [userId],
    )) as Array<{
      id: number;
      family_id: number | null;
      workspace: string | null;
      mfa: number | boolean;
      new_device?: number | boolean | null;
      ip_address: string | null;
      user_agent: string | null;
      created_at: Date | string;
      last_seen_at: Date | string;
      expires_at: Date | string;
    }>;
    const byFamily = new Map<number, SignInSummary>();
    // Roots first so each family's device/IP come from the sign-in itself.
    const ordered = [...rows].sort(
      (a, b) => Number(a.family_id != null) - Number(b.family_id != null),
    );
    for (const r of ordered) {
      const fid = Number(r.family_id ?? r.id);
      const seen = iso(r.last_seen_at);
      let f = byFamily.get(fid);
      if (!f) {
        f = {
          id: fid,
          ip: r.ip_address ?? null,
          userAgent: r.user_agent ?? null,
          mfa: Boolean(Number(r.mfa)),
          newDevice: Boolean(Number(r.new_device ?? 0)),
          signedInAt: iso(r.created_at),
          lastSeenAt: seen,
          expiresAt: iso(r.expires_at),
          workspaces: [],
        };
        byFamily.set(fid, f);
      }
      if (seen > f.lastSeenAt) f.lastSeenAt = seen;
      if (r.workspace && !f.workspaces.includes(r.workspace)) f.workspaces.push(r.workspace);
    }
    // A workspace session can outlive its root (root expired first); it is
    // still live, so it is listed under its family id and can be ended.
    return [...byFamily.values()].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  }

  /**
   * The user's recent sign-ins from new devices (newest first). Rows are kept
   * SESSION_RETENTION_DAYS after they expire, so older notices age out.
   */
  public async listNewDeviceSignIns(userId: number, limit = 20): Promise<NewDeviceSignIn[]> {
    const rows = (await this.db.query(
      `SELECT id, ip_address, user_agent, created_at, revoked_at, expires_at
         FROM auth_sessions
        WHERE user_id = ? AND new_device = 1 AND family_id IS NULL
        ORDER BY id DESC
        LIMIT ${Math.max(1, Math.min(100, Math.floor(limit)))}`,
      [userId],
    )) as Array<{
      id: number;
      ip_address: string | null;
      user_agent: string | null;
      created_at: Date | string;
      revoked_at: Date | string | null;
      expires_at: Date | string;
    }>;
    return rows.map((r) => ({
      id: Number(r.id),
      ip: r.ip_address ?? null,
      userAgent: r.user_agent ?? null,
      at: iso(r.created_at),
      active: !r.revoked_at && new Date(r.expires_at).getTime() > Date.now(),
    }));
  }

  /** Signs out every sign-in of the user, optionally sparing one. */
  public revokeAllForUser(
    userId: number,
    reason: RevokeReason,
    exceptFamilyId?: number | null,
  ): Promise<number> {
    return revokeUserSessions(this.db, userId, reason, exceptFamilyId);
  }

  /** Deletes bell events older than SECURITY_NOTICE_RETENTION_DAYS (batched). */
  public purgeOldNotices(batch = 5000): Promise<number> {
    return purgeOldSecurityNotices(this.db, batch);
  }

  /** Deletes rows that expired more than SESSION_RETENTION_DAYS ago (batched). */
  public async purgeExpired(batch = 5000): Promise<number> {
    const res = (await this.db.query(
      `DELETE FROM auth_sessions
        WHERE expires_at < (NOW(6) - INTERVAL ${SESSION_RETENTION_DAYS} DAY) LIMIT ${Number(batch)}`,
    )) as { affectedRows?: number };
    return Number(res?.affectedRows ?? 0);
  }
}
