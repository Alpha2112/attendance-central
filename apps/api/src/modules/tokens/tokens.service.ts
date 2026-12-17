import { Injectable, Inject } from '@nestjs/common';
import crypto from 'node:crypto';
import { DatabaseClient } from '@attendance/database';

export type UserTokenType =
  | 'EMAIL_VERIFY'
  | 'PASSWORD_RESET'
  | 'INVITE'
  | 'AUTH_HANDOFF'
  | 'MFA_CHALLENGE';

/** Default lifetimes per token type. */
export const TOKEN_TTL_MS: Record<UserTokenType, number> = {
  EMAIL_VERIFY: 24 * 60 * 60 * 1000, // 24h
  PASSWORD_RESET: 60 * 60 * 1000, // 1h
  INVITE: 72 * 60 * 60 * 1000, // 72h
  // Cross-subdomain sign-in handoff: single-use, very short-lived (Phase C).
  AUTH_HANDOFF: 2 * 60 * 1000, // 2 min
  // Password accepted, two-step code pending: single-use, short-lived.
  MFA_CHALLENGE: 5 * 60 * 1000, // 5 min
};

/**
 * Single-use, hashed, expiring tokens backing email verification, password reset
 * and invites (Phase 2). The opaque token is returned only once (to embed in a
 * link); only its SHA-256 hash is ever stored.
 */
@Injectable()
export class TokensService {
  constructor(@Inject(DatabaseClient) private readonly db: DatabaseClient) {}

  private hash(raw: string): string {
    return crypto.createHash('sha256').update(raw).digest('hex');
  }

  /**
   * Issues a new token for the user, replacing any outstanding unused tokens of
   * the same type (so only the latest link works). Returns the RAW token.
   */
  public async issue(
    userId: number,
    type: UserTokenType,
    context: string | null = null,
  ): Promise<string> {
    const raw = crypto.randomBytes(32).toString('base64url');
    const tokenHash = this.hash(raw);
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS[type]);

    // Invalidate previous unused tokens of this type for the user.
    await this.db.query(
      'DELETE FROM user_tokens WHERE user_id = ? AND type = ? AND used_at IS NULL',
      [userId, type],
    );
    await this.db.query(
      'INSERT INTO user_tokens (user_id, type, context, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)',
      [userId, type, context, tokenHash, expiresAt],
    );
    return raw;
  }

  /**
   * Validates + consumes a token. Returns the owning userId, or null when the
   * token is unknown, of the wrong type, already used, or expired. Marks it used
   * atomically so it cannot be replayed.
   */
  public async consume(type: UserTokenType, raw: string): Promise<number | null> {
    const row = await this.consumeWithContext(type, raw);
    return row ? row.userId : null;
  }

  /**
   * Like consume(), but also returns the context the token was issued with
   * (e.g. the workspace a handoff ticket was authorized for).
   */
  public async consumeWithContext(
    type: UserTokenType,
    raw: string,
  ): Promise<{ userId: number; context: string | null } | null> {
    const tokenHash = this.hash((raw || '').trim());
    if (!raw) return null;
    const rows = (await this.db.query(
      `SELECT id, user_id, context FROM user_tokens
       WHERE token_hash = ? AND type = ? AND used_at IS NULL AND expires_at > NOW(6) LIMIT 1`,
      [tokenHash, type],
    )) as Array<{ id: number; user_id: number; context: string | null }>;
    const row = rows[0];
    if (!row) return null;
    // Single-use: mark consumed; if another request raced us, affectedRows = 0.
    const res = (await this.db.query(
      'UPDATE user_tokens SET used_at = NOW(6) WHERE id = ? AND used_at IS NULL',
      [row.id],
    )) as unknown as { affectedRows?: number };
    if (res && typeof res.affectedRows === 'number' && res.affectedRows === 0) return null;
    return { userId: Number(row.user_id), context: row.context ?? null };
  }

  /**
   * Looks up a live (unused, unexpired) token WITHOUT consuming it — for
   * multi-step flows such as a two-step sign-in challenge.
   */
  public async peek(
    type: UserTokenType,
    raw: string,
  ): Promise<{ id: number; userId: number; context: string | null; attempts: number } | null> {
    if (!raw) return null;
    const rows = (await this.db.query(
      `SELECT id, user_id, context, attempts FROM user_tokens
       WHERE token_hash = ? AND type = ? AND used_at IS NULL AND expires_at > NOW(6) LIMIT 1`,
      [this.hash(raw.trim()), type],
    )) as Array<{ id: number; user_id: number; context: string | null; attempts: number }>;
    const row = rows[0];
    if (!row) return null;
    return {
      id: Number(row.id),
      userId: Number(row.user_id),
      context: row.context ?? null,
      attempts: Number(row.attempts) || 0,
    };
  }

  /**
   * Counts a wrong attempt against a token; once `max` is reached the token is
   * invalidated. Returns the attempts left (0 = now invalid).
   */
  public async recordFailedAttempt(id: number, max: number): Promise<number> {
    await this.db.query(
      `UPDATE user_tokens
          SET attempts = attempts + 1,
              used_at = IF(attempts >= ?, NOW(6), used_at)
        WHERE id = ? AND used_at IS NULL`,
      [max, id],
    );
    const rows = (await this.db.query('SELECT attempts, used_at FROM user_tokens WHERE id = ?', [
      id,
    ])) as Array<{ attempts: number; used_at: Date | null }>;
    const row = rows[0];
    if (!row || row.used_at) return 0;
    return Math.max(0, max - Number(row.attempts));
  }

  /** Consumes a token found with peek(); false if it was used meanwhile (race). */
  public async consumeById(id: number): Promise<boolean> {
    const res = (await this.db.query(
      'UPDATE user_tokens SET used_at = NOW(6) WHERE id = ? AND used_at IS NULL AND expires_at > NOW(6)',
      [id],
    )) as unknown as { affectedRows?: number };
    return !(res && typeof res.affectedRows === 'number' && res.affectedRows === 0);
  }
}
