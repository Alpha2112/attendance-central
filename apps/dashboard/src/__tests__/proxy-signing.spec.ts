import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { proxyContextSigningInput } from '@attendance/contracts';
import { INSECURE_PROXY_SHARED_SECRET_DEFAULT } from '@attendance/config';
import { clientIpFrom, proxySharedSecret, signedContextHeaders } from '../lib/proxy-signing';

const SECRET = 'test-proxy-secret-value-0123456789abcdef';

describe('dashboard proxy signing', () => {
  it('signs exactly the shared format the API verifies', () => {
    const h = signedContextHeaders(
      { kind: 'tenant', subdomain: 'acme', clientIp: '203.0.113.7' },
      SECRET,
      1_800_000_000_000,
    );
    const expected = createHmac('sha256', SECRET)
      .update(
        proxyContextSigningInput({
          timestamp: '1800000000000',
          kind: 'tenant',
          subdomain: 'acme',
          clientIp: '203.0.113.7',
        }),
      )
      .digest('hex');
    expect(h).toEqual({
      'x-proxy-ts': '1800000000000',
      'x-proxy-signature': expected,
      'x-workspace-kind': 'tenant',
      'x-workspace-subdomain': 'acme',
      'x-client-ip': '203.0.113.7',
    });
  });

  it('always signs, even with no workspace (central / localhost)', () => {
    const h = signedContextHeaders({ kind: '', subdomain: '', clientIp: '' }, SECRET, 1);
    expect(Object.keys(h).sort()).toEqual(['x-proxy-signature', 'x-proxy-ts']);
  });

  it('client IP: rightmost X-Forwarded-For entry (added by the nearest trusted proxy)', () => {
    const get = (v: Record<string, string>) => (n: string) => v[n] ?? null;
    expect(clientIpFrom(get({ 'x-forwarded-for': '6.6.6.6, 198.51.100.4' }), {})).toBe(
      '198.51.100.4',
    );
    expect(clientIpFrom(get({}), {})).toBe('');
    expect(
      clientIpFrom(get({ 'x-real-ip': ' 198.51.100.9 ' }), { CLIENT_IP_HEADER: 'X-Real-IP' }),
    ).toBe('198.51.100.9');
  });

  it('secret fails closed in production', () => {
    expect(() => proxySharedSecret({ NODE_ENV: 'production' })).toThrow();
    expect(() =>
      proxySharedSecret({
        NODE_ENV: 'production',
        PROXY_SHARED_SECRET: INSECURE_PROXY_SHARED_SECRET_DEFAULT,
      }),
    ).toThrow();
    expect(() =>
      proxySharedSecret({ NODE_ENV: 'production', PROXY_SHARED_SECRET: 'short' }),
    ).toThrow();
    expect(proxySharedSecret({ NODE_ENV: 'production', PROXY_SHARED_SECRET: SECRET })).toBe(SECRET);
    expect(proxySharedSecret({ NODE_ENV: 'development' })).toBe(
      INSECURE_PROXY_SHARED_SECRET_DEFAULT,
    );
  });
});
