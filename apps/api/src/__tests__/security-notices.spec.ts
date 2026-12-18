/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest';
import {
  recordSecurityNotice,
  listSecurityNotices,
  adoptSecurityNotices,
  purgeOldSecurityNotices,
  SECURITY_NOTICE_TITLES,
} from '../modules/auth/security-notices.js';

/** Bell events for password and two-step changes (migration 046). */
describe('security notices store', () => {
  it('records the event for the user, with where it came from', async () => {
    const db = { query: vi.fn(async () => ({ affectedRows: 1 })) };
    await recordSecurityNotice(db, {
      userId: 7,
      kind: 'PASSWORD_CHANGED',
      ip: '203.0.113.5',
      userAgent: 'UA',
      actorFamilyId: 12,
    });
    const [sql, p] = db.query.mock.calls[0] as any[];
    expect(sql).toContain('INSERT INTO security_notices');
    expect(p).toEqual([7, 'PASSWORD_CHANGED', null, '203.0.113.5', 'UA', 0, 12]);
  });

  it("an administrator's IP and browser are never stored on the member's notice", async () => {
    const db = { query: vi.fn(async () => ({ affectedRows: 1 })) };
    await recordSecurityNotice(db, {
      userId: 7,
      kind: 'ADMIN_PASSWORD_RESET',
      ip: '198.51.100.2',
      userAgent: 'admin',
      byAdmin: true,
    });
    const p = (db.query.mock.calls[0] as any[])[1];
    expect(p.slice(3, 6)).toEqual([null, null, 1]);
  });

  it('never throws (the security action already happened)', async () => {
    const db = { query: vi.fn(async () => Promise.reject(new Error('db down'))) };
    await expect(
      recordSecurityNotice(db, { userId: 7, kind: 'MFA_DISABLED' }),
    ).resolves.toBeUndefined();
    await expect(adoptSecurityNotices(db, 7, 1, 2)).resolves.toBeUndefined();
  });

  it('lists only this user, newest first, with server-owned titles; unknown kinds hidden', async () => {
    const at = new Date('2026-12-18T09:00:00Z');
    const db = {
      query: vi.fn(async () => [
        {
          id: 3,
          kind: 'MFA_DISABLED',
          detail: null,
          ip_address: '1.1.1.1',
          user_agent: 'x',
          by_admin: 0,
          actor_family_id: 9,
          created_at: at,
        },
        {
          id: 2,
          kind: '<script>',
          detail: 'x',
          ip_address: null,
          user_agent: null,
          by_admin: 0,
          actor_family_id: null,
          created_at: at,
        },
        {
          id: 1,
          kind: 'ADMIN_PASSWORD_RESET',
          detail: null,
          ip_address: null,
          user_agent: null,
          by_admin: 1,
          actor_family_id: null,
          created_at: at,
        },
      ]),
    };
    const out = await listSecurityNotices(db, 7, 999);
    const [sql, params] = db.query.mock.calls[0] as any[];
    expect(sql).toMatch(/WHERE user_id = \?\s+ORDER BY id DESC/);
    expect(sql).toContain('LIMIT 100');
    expect(params).toEqual([7]);
    expect(out.map((n) => n.kind)).toEqual(['MFA_DISABLED', 'ADMIN_PASSWORD_RESET']);
    expect(out[0]).toMatchObject({ title: SECURITY_NOTICE_TITLES.MFA_DISABLED, actorFamilyId: 9 });
    expect(out[1]).toMatchObject({ byAdmin: true, ip: null });
  });

  it('adopt moves events to the new sign-in of the same user only', async () => {
    const db = { query: vi.fn(async () => ({ affectedRows: 1 })) };
    await adoptSecurityNotices(db, 7, 5, 6);
    expect(db.query.mock.calls[0]).toEqual([
      'UPDATE security_notices SET actor_family_id = ? WHERE user_id = ? AND actor_family_id = ?',
      [6, 7, 5],
    ]);
  });

  it('purges events older than the retention window', async () => {
    const db = { query: vi.fn(async () => ({ affectedRows: 3 })) };
    expect(await purgeOldSecurityNotices(db)).toBe(3);
    expect((db.query.mock.calls[0] as any[])[0]).toMatch(/INTERVAL 90 DAY/);
  });
});
