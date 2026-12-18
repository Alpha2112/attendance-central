import { Inject, Injectable } from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';
import { createHash, randomBytes } from 'node:crypto';

/**
 * "Remember this device" (migration 047). A remembered browser holds a random
 * secret in an HttpOnly cookie (set by the dashboard proxy); only its SHA-256
 * is stored. For TRUSTED_DEVICE_DAYS a sign-in that presents it is not flagged
 * as a new device and — when the device was remembered after passing two-step
 * — skips the two-step code. The password is always required.
 */

/** How long a remembered device stays trusted. Fixed: not renewed on use. */
export const TRUSTED_DEVICE_DAYS = 30;
/** Expired / forgotten rows are kept this long before the daily cleanup. */
export const TRUSTED_DEVICE_RETENTION_DAYS = 7;
/** At most this many secrets are read from one request (one per account). */
export const MAX_TRUST_TOKENS = 5;

/** A secret is 32 random bytes, base64url (43 chars). */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

interface Queryable {
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

export const hashTrustToken = (raw: string): string =>
  createHash('sha256').update(raw).digest('hex');

/**
 * The well-formed secrets of a request's `x-device-trust` header (the proxy
 * sends the cookie's value: secrets joined by "."). Anything else is ignored.
 */
export function parseTrustTokens(header: string | string[] | null | undefined): string[] {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw || typeof raw !== 'string' || raw.length > 1000) return [];
  return [...new Set(raw.split(/[.,\s]+/).filter((t) => TOKEN_RE.test(t)))].slice(
    0,
    MAX_TRUST_TOKENS,
  );
}

export interface TrustedDeviceMatch {
  id: number;
  /** Remembered on a two-step sign-in: may skip the code. */
  withMfa: boolean;
}

export interface TrustedDeviceSummary {
  id: number;
  ip: string | null;
  userAgent: string | null;
  withMfa: boolean;
  rememberedAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  /** This browser holds the device's secret. */
  thisDevice: boolean;
}

const iso = (v: Date | string | null | undefined): string | null =>
  v == null ? null : new Date(v).toISOString();

/**
 * Forgets every remembered device of a user. Called with every "end all
 * sessions" (sign out everywhere / other sessions, password and two-step
 * changes and resets), so a trust never outlives the sign-ins it came from.
 */
export async function revokeTrustedDevices(
  db: Queryable,
  userId: number,
  reason: string,
): Promise<number> {
  const res = (await db.query(
    `UPDATE trusted_devices SET revoked_at = NOW(6), revoked_reason = ?
      WHERE user_id = ? AND revoked_at IS NULL`,
    [reason, userId],
  )) as { affectedRows?: number } | undefined;
  return Number(res?.affectedRows ?? 0);
}

@Injectable()
export class TrustedDevicesService {
  constructor(@Inject(DatabaseClient) private readonly db: DatabaseClient) {}

  /** Remembers this browser for the user; returns the secret for the cookie. */
  public async remember(input: {
    userId: number;
    withMfa: boolean;
    ip?: string | null;
    userAgent?: string | null;
  }): Promise<{ token: string; expiresAt: string }> {
    const token = randomBytes(32).toString('base64url');
    const expires = new Date(Date.now() + TRUSTED_DEVICE_DAYS * 24 * 60 * 60 * 1000);
    await this.db.query(
      `INSERT INTO trusted_devices
         (user_id, token_hash, with_mfa, ip_address, user_agent, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        input.userId,
        hashTrustToken(token),
        input.withMfa ? 1 : 0,
        input.ip ?? null,
        (input.userAgent ?? '').slice(0, 255) || null,
        expires,
      ],
    );
    return { token, expiresAt: expires.toISOString() };
  }

  /**
   * The live trusted device of this user among the presented secrets (another
   * account's secret in the same browser never matches), and marks it used.
   */
  public async match(userId: number, tokens: string[]): Promise<TrustedDeviceMatch | null> {
    if (!tokens.length) return null;
    const hashes = tokens.slice(0, MAX_TRUST_TOKENS).map(hashTrustToken);
    const rows = (await this.db.query(
      `SELECT id, with_mfa FROM trusted_devices
        WHERE user_id = ? AND token_hash IN (${hashes.map(() => '?').join(', ')})
          AND revoked_at IS NULL AND expires_at > NOW(6)
        ORDER BY with_mfa DESC, id DESC LIMIT 1`,
      [userId, ...hashes],
    )) as Array<{ id: number | string; with_mfa: number | boolean }> | undefined;
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) return null;
    await this.db.query('UPDATE trusted_devices SET last_used_at = NOW(6) WHERE id = ?', [
      Number(row.id),
    ]);
    return { id: Number(row.id), withMfa: Boolean(Number(row.with_mfa)) };
  }

  /** The user's live remembered devices, newest first. */
  public async list(userId: number, tokens: string[] = []): Promise<TrustedDeviceSummary[]> {
    const mine = new Set(tokens.map(hashTrustToken));
    const rows = (await this.db.query(
      `SELECT id, token_hash, with_mfa, ip_address, user_agent, created_at, last_used_at, expires_at
         FROM trusted_devices
        WHERE user_id = ? AND revoked_at IS NULL AND expires_at > NOW(6)
        ORDER BY id DESC LIMIT 50`,
      [userId],
    )) as Array<{
      id: number | string;
      token_hash: string;
      with_mfa: number | boolean;
      ip_address: string | null;
      user_agent: string | null;
      created_at: Date | string;
      last_used_at: Date | string | null;
      expires_at: Date | string;
    }>;
    return (Array.isArray(rows) ? rows : []).map((r) => ({
      id: Number(r.id),
      ip: r.ip_address ?? null,
      userAgent: r.user_agent ?? null,
      withMfa: Boolean(Number(r.with_mfa)),
      rememberedAt: iso(r.created_at) ?? '',
      lastUsedAt: iso(r.last_used_at),
      expiresAt: iso(r.expires_at) ?? '',
      thisDevice: mine.has(r.token_hash),
    }));
  }

  /** Forgets one of the user's devices; false when it is not theirs or not live. */
  public async forget(userId: number, id: number): Promise<boolean> {
    const res = (await this.db.query(
      `UPDATE trusted_devices SET revoked_at = NOW(6), revoked_reason = 'FORGOTTEN'
        WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
      [id, userId],
    )) as { affectedRows?: number } | undefined;
    return Number(res?.affectedRows ?? 0) > 0;
  }

  /** Forgets every device of the user. */
  public forgetAll(userId: number, reason = 'FORGOTTEN'): Promise<number> {
    return revokeTrustedDevices(this.db, userId, reason);
  }

  /** Deletes rows expired or revoked more than the retention period ago (batched). */
  public async purgeOld(batch = 5000): Promise<number> {
    const res = (await this.db.query(
      `DELETE FROM trusted_devices
        WHERE expires_at < (NOW(6) - INTERVAL ${TRUSTED_DEVICE_RETENTION_DAYS} DAY)
           OR revoked_at < (NOW(6) - INTERVAL ${TRUSTED_DEVICE_RETENTION_DAYS} DAY)
        LIMIT ${Number(batch)}`,
    )) as { affectedRows?: number } | undefined;
    return Number(res?.affectedRows ?? 0);
  }
}
