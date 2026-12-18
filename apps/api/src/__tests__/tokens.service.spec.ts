import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for TokensService (Phase 2): single-use, hashed, expiring tokens.
 * The DB is mocked; the concern is that a token round-trips once and that used,
 * expired, or wrong-type tokens are rejected (no replay).
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn() }));

vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));

const { TokensService } = await import('../modules/tokens/tokens.service.js');

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = { query: h.dbQuery } as any;
/* eslint-enable @typescript-eslint/no-explicit-any */

beforeEach(() => vi.clearAllMocks());

describe('TokensService.issue', () => {
  it('invalidates prior unused tokens, inserts a hash, and returns an opaque token', async () => {
    h.dbQuery.mockResolvedValue([]);
    const svc = new TokensService(db);
    const raw = await svc.issue(42, 'EMAIL_VERIFY');

    expect(typeof raw).toBe('string');
    expect(raw.length).toBeGreaterThan(20);
    // First call deletes previous unused tokens of this type.
    expect(h.dbQuery.mock.calls[0]![0]).toMatch(/DELETE FROM user_tokens/i);
    // Second call inserts — and never stores the raw token, only its hash.
    const [insertSql, insertParams] = h.dbQuery.mock.calls[1]!;
    expect(insertSql).toMatch(/INSERT INTO user_tokens/i);
    expect(insertParams).toContain(42);
    expect(insertParams).not.toContain(raw); // raw token is not persisted
    expect(insertParams.some((p: unknown) => p === raw)).toBe(false);
  });
});

describe('TokensService.consume', () => {
  it('returns the userId and marks the token used (single-use)', async () => {
    h.dbQuery
      .mockResolvedValueOnce([{ id: 7, user_id: 99 }]) // SELECT valid token
      .mockResolvedValueOnce({ affectedRows: 1 }); // UPDATE used_at
    const svc = new TokensService(db);
    const userId = await svc.consume('PASSWORD_RESET', 'sometoken');
    expect(userId).toBe(99);
    expect(h.dbQuery.mock.calls[1]![0]).toMatch(/UPDATE user_tokens SET used_at/i);
  });

  it('rejects an unknown / expired / wrong-type token', async () => {
    h.dbQuery.mockResolvedValueOnce([]); // SELECT finds nothing
    const svc = new TokensService(db);
    expect(await svc.consume('EMAIL_VERIFY', 'nope')).toBeNull();
  });

  it('rejects an empty token without hitting the DB', async () => {
    const svc = new TokensService(db);
    expect(await svc.consume('INVITE', '')).toBeNull();
    expect(h.dbQuery).not.toHaveBeenCalled();
  });

  it('rejects when a concurrent request already consumed it (affectedRows 0)', async () => {
    h.dbQuery
      .mockResolvedValueOnce([{ id: 7, user_id: 99 }])
      .mockResolvedValueOnce({ affectedRows: 0 }); // lost the race
    const svc = new TokensService(db);
    expect(await svc.consume('PASSWORD_RESET', 'raced')).toBeNull();
  });
});
