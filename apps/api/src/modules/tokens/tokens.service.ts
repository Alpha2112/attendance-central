import { Injectable, Inject } from '@nestjs/common';
import crypto from 'node:crypto';
import { DatabaseClient } from '@attendance/database';

export type UserTokenType = 'EMAIL_VERIFY' | 'PASSWORD_RESET' | 'INVITE' | 'AUTH_HANDOFF';

/** Default lifetimes per token type. */
export const TOKEN_TTL_MS: Record<UserTokenType, number> = {
  EMAIL_VERIFY: 24 * 60 * 60 * 1000, // 24h
  PASSWORD_RESET: 60 * 60 * 1000, // 1h
  INVITE: 72 * 60 * 60 * 1000, // 72h
  // Cross-subdomain sign-in handoff: single-use, very short-lived (Phase C).
  AUTH_HANDOFF: 2 * 60 * 1000, // 2 min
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
  public async issue(userId: number, type: UserTokenType): Promise<string> {
    const raw = crypto.randomBytes(32).toString('base64url');
    const tokenHash = this.hash(raw);
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS[type]);

    // Invalidate previous unused tokens of this type for the user.
    await this.db.query(
      'DELETE FROM user_tokens WHERE user_id = ? AND type = ? AND used_at IS NULL',
      [userId, type],
    );
    await this.db.query(
      'INSERT INTO user_tokens (user_id, type, token_hash, expires_at) VALUES (?, ?, ?, ?)',
      [userId, type, tokenHash, expiresAt],
    );
    return raw;
  }

  /**
   * Validates + consumes a token. Returns the owning userId, or null when the
   * token is unknown, of the wrong type, already used, or expired. Marks it used
   * atomically so it cannot be replayed.
   */
  public async consume(type: UserTokenType, raw: string): Promise<number | null> {
    const tokenHash = this.hash((raw || '').trim());
    if (!raw) return null;
    const rows = (await this.db.query(
      `SELECT id, user_id FROM user_tokens
       WHERE token_hash = ? AND type = ? AND used_at IS NULL AND expires_at > NOW(6) LIMIT 1`,
      [tokenHash, type],
    )) as Array<{ id: number; user_id: number }>;
    const row = rows[0];
    if (!row) return null;
    // Single-use: mark consumed; if another request raced us, affectedRows = 0.
    const res = (await this.db.query(
      'UPDATE user_tokens SET used_at = NOW(6) WHERE id = ? AND used_at IS NULL',
      [row.id],
    )) as unknown as { affectedRows?: number };
    if (res && typeof res.affectedRows === 'number' && res.affectedRows === 0) return null;
    return row.user_id;
  }
}
