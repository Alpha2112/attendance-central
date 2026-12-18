import { describe, expect, it } from 'vitest';
import {
  cookieDomainFor,
  extractDeviceTrust,
  forwardsDeviceTrust,
  isSignInPath,
  mergeTokens,
} from '../lib/device-trust';

const tok = (c: string) => c.repeat(43);

describe('device trust cookie (Remember this device)', () => {
  it('takes the secret out of a sign-in response and makes an HttpOnly cookie for /api/auth', () => {
    const body = JSON.stringify({
      token: 'jwt',
      user: { id: 1 },
      deviceTrust: { token: tok('a'), expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    });
    const r = extractDeviceTrust(body, { existing: null, host: 'lvh.me:3001', secure: false });
    expect(JSON.parse(r.body)).toEqual({ token: 'jwt', user: { id: 1 } });
    expect(r.body).not.toContain(tok('a'));
    expect(r.cookie).toMatchObject({
      name: 'device_trust',
      value: tok('a'),
      options: { httpOnly: true, sameSite: 'lax', path: '/api/auth', domain: 'lvh.me' },
    });
    expect(r.cookie!.options.maxAge).toBeGreaterThan(86_000);
  });

  it('leaves other responses alone and drops a malformed secret', () => {
    expect(
      extractDeviceTrust('not json', { existing: null, host: null, secure: false }),
    ).toEqual({ body: 'not json', cookie: null });
    const plain = JSON.stringify({ token: 'jwt' });
    expect(extractDeviceTrust(plain, { existing: null, host: null, secure: false }).body).toBe(
      plain,
    );
    const bad = extractDeviceTrust(JSON.stringify({ token: 'jwt', deviceTrust: { token: 'x' } }), {
      existing: null,
      host: null,
      secure: false,
    });
    expect(bad.cookie).toBeNull();
    expect(bad.body).not.toContain('deviceTrust');
  });

  it('keeps several accounts: newest first, deduplicated, at most five', () => {
    const existing = [tok('b'), tok('c'), 'junk'].join('.');
    expect(mergeTokens(existing, tok('a'))).toBe([tok('a'), tok('b'), tok('c')].join('.'));
    expect(mergeTokens(tok('a'), tok('a'))).toBe(tok('a'));
    const many = ['b', 'c', 'd', 'e', 'f'].map(tok).join('.');
    expect(mergeTokens(many, tok('a')).split('.')).toHaveLength(5);
  });

  it('is shared across the workspace root, host-only on localhost hosts', () => {
    expect(cookieDomainFor('acme.lvh.me:3001')).toBe('lvh.me');
    expect(cookieDomainFor('www.lvh.me:3001')).toBe('lvh.me');
    expect(cookieDomainFor('localhost:3001')).toBeNull();
    expect(cookieDomainFor('acme.localhost:3001')).toBeNull();
    expect(cookieDomainFor(null)).toBeNull();
  });

  it('is only read from / written on the auth calls', () => {
    expect(isSignInPath(['auth', 'login'])).toBe(true);
    expect(isSignInPath(['auth', 'mfa', 'verify'])).toBe(true);
    expect(isSignInPath(['auth', 'mfa', 'enroll', 'confirm'])).toBe(true);
    expect(isSignInPath(['auth', 'me'])).toBe(false);
    expect(forwardsDeviceTrust(['auth', 'trusted-devices'])).toBe(true);
    expect(forwardsDeviceTrust(['devices'])).toBe(false);
  });
});
