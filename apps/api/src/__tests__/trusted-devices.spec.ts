/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));

const { TrustedDevicesService, parseTrustTokens, hashTrustToken, TRUSTED_DEVICE_DAYS } =
  await import('../modules/auth/trusted-devices.js');

const good = 'A'.repeat(42) + 'b';

describe('parseTrustTokens', () => {
  it('keeps only well-formed secrets, deduplicated and capped', () => {
    expect(parseTrustTokens(undefined)).toEqual([]);
    expect(parseTrustTokens('junk.' + good + '.' + good)).toEqual([good]);
    expect(parseTrustTokens([good])).toEqual([good]);
    const many = Array.from({ length: 8 }, (_, i) => 'x'.repeat(42) + String(i)).join('.');
    expect(parseTrustTokens(many)).toHaveLength(5);
    expect(parseTrustTokens('a'.repeat(1001))).toEqual([]);
  });
});

describe('TrustedDevicesService (SQL)', () => {
  it('remember stores only the hash of a fresh secret, valid for 30 days', async () => {
    const db = { query: vi.fn(async () => ({ affectedRows: 1 })) } as any;
    const r = await new TrustedDevicesService(db).remember({
      userId: 7,
      withMfa: true,
      ip: '1.2.3.4',
      userAgent: 'UA',
    });
    expect(r.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [sql, p] = db.query.mock.calls[0];
    expect(sql).toContain('INSERT INTO trusted_devices');
    expect(p).toContain(hashTrustToken(r.token));
    expect(p).not.toContain(r.token);
    const days = (Date.parse(r.expiresAt) - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(TRUSTED_DEVICE_DAYS);
  });

  it("match looks up the user's own live rows by hash and marks the device used", async () => {
    const db = {
      query: vi.fn(async (sql: string) =>
        sql.startsWith('SELECT') ? [{ id: 3, with_mfa: 1 }] : { affectedRows: 1 },
      ),
    } as any;
    const svc = new TrustedDevicesService(db);
    expect(await svc.match(7, [])).toBeNull();
    expect(db.query).not.toHaveBeenCalled();
    expect(await svc.match(7, [good])).toEqual({ id: 3, withMfa: true });
    const [sql, p] = db.query.mock.calls[0];
    expect(sql).toContain('user_id = ?');
    expect(sql).toContain('revoked_at IS NULL');
    expect(sql).toContain('expires_at > NOW(6)');
    expect(p).toEqual([7, hashTrustToken(good)]);
    expect(db.query.mock.calls[1][0]).toContain('last_used_at');
  });

  it('forget is scoped to the owner', async () => {
    const db = { query: vi.fn(async () => ({ affectedRows: 0 })) } as any;
    expect(await new TrustedDevicesService(db).forget(7, 3)).toBe(false);
    expect(db.query.mock.calls[0][0]).toContain('user_id = ?');
    expect(db.query.mock.calls[0][1]).toEqual([3, 7]);
  });

  it('list marks the device this browser holds', async () => {
    const db = {
      query: vi.fn(async () => [
        {
          id: 1,
          token_hash: hashTrustToken(good),
          with_mfa: 1,
          ip_address: null,
          user_agent: 'UA',
          created_at: new Date(),
          last_used_at: null,
          expires_at: new Date(Date.now() + 1000),
        },
        {
          id: 2,
          token_hash: 'other',
          with_mfa: 0,
          ip_address: null,
          user_agent: 'UA',
          created_at: new Date(),
          last_used_at: null,
          expires_at: new Date(Date.now() + 1000),
        },
      ]),
    } as any;
    const list = await new TrustedDevicesService(db).list(7, [good]);
    expect(list.map((d) => [d.id, d.thisDevice, d.withMfa])).toEqual([
      [1, true, true],
      [2, false, false],
    ]);
    expect(JSON.stringify(list)).not.toContain(hashTrustToken(good));
  });
});
