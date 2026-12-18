import { describe, expect, it } from 'vitest';
import { formatLeft, nextSessionAction, tokenTimes } from '../lib/session-timing';

const MIN = 60_000;
const T0 = 1_800_000_000_000;
const times = { iat: T0, exp: T0 + 30 * MIN };

describe('sliding session timing', () => {
  it('reads iat/exp from a token', () => {
    const body = Buffer.from(JSON.stringify({ iat: 100, exp: 1900 })).toString('base64url');
    expect(tokenTimes(`h.${body}.s`)).toEqual({ iat: 100_000, exp: 1_900_000 });
    expect(tokenTimes('nope')).toBeNull();
    expect(tokenTimes(null)).toBeNull();
  });

  it('renews only after real activity since the token was issued, at most once a minute', () => {
    const at = (now: number, lastActivity: number) =>
      nextSessionAction({ now, times, lastActivity }).kind;
    expect(at(T0 + 5 * MIN, T0 - 1)).toBe('ok'); // no activity since issue
    expect(at(T0 + 30_000, T0 + 10_000)).toBe('ok'); // too soon
    expect(at(T0 + 5 * MIN, T0 + 4 * MIN)).toBe('refresh');
  });

  it('warns two minutes before an idle sign-out, then expires', () => {
    expect(nextSessionAction({ now: T0 + 27 * MIN, times, lastActivity: 0 }).kind).toBe('ok');
    expect(nextSessionAction({ now: T0 + 29 * MIN, times, lastActivity: 0 })).toEqual({
      kind: 'warn',
      msLeft: MIN,
      reason: 'idle',
    });
    expect(nextSessionAction({ now: T0 + 30 * MIN, times, lastActivity: 0 })).toEqual({
      kind: 'expired',
      reason: 'idle',
    });
  });

  it('activity during the warning renews instead', () => {
    expect(
      nextSessionAction({ now: T0 + 29 * MIN, times, lastActivity: T0 + 29 * MIN - 1 }).kind,
    ).toBe('refresh');
  });

  it('at the maximum lifetime it cannot be renewed: warns and ends as "max"', () => {
    const maxExpiresAt = times.exp;
    expect(
      nextSessionAction({ now: T0 + 29 * MIN, times, lastActivity: T0 + 29 * MIN, maxExpiresAt }),
    ).toEqual({ kind: 'warn', msLeft: MIN, reason: 'max' });
    expect(
      nextSessionAction({ now: T0 + 31 * MIN, times, lastActivity: T0 + 31 * MIN, maxExpiresAt }),
    ).toEqual({ kind: 'expired', reason: 'max' });
  });

  it('formats the time left', () => {
    expect(formatLeft(65_000)).toBe('1:05');
    expect(formatLeft(0)).toBe('0:00');
  });
});
