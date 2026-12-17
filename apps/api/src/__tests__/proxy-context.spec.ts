import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { proxyContextSigningInput } from '@attendance/contracts';
import {
  clientIpOf,
  signProxyContext,
  verifyAndStripProxyContext,
} from '../common/proxy-context.js';

const SECRET = 'test-proxy-secret-value-0123456789abcdef';
const NOW = 1_800_000_000_000;

function signed(over: Record<string, string> = {}, ts = NOW, secret = SECRET) {
  const f = { timestamp: String(ts), kind: 'tenant', subdomain: 'acme', clientIp: '203.0.113.7' };
  return {
    'x-proxy-ts': f.timestamp,
    'x-proxy-signature': signProxyContext(secret, f),
    'x-workspace-kind': f.kind,
    'x-workspace-subdomain': f.subdomain,
    'x-client-ip': f.clientIp,
    ...over,
  } as Record<string, string | undefined>;
}

describe('signed proxy context', () => {
  it('uses the shared format: HMAC-SHA256 over the contracts signing input', () => {
    const f = { timestamp: '1', kind: 'admin', subdomain: '', clientIp: '' };
    const independent = createHmac('sha256', SECRET)
      .update(proxyContextSigningInput(f))
      .digest('hex');
    expect(signProxyContext(SECRET, f)).toBe(independent);
    expect(proxyContextSigningInput(f)).toBe('v1\n1\nadmin\n\n');
  });

  it('keeps a valid, fresh context and marks it verified', () => {
    const h = signed();
    expect(verifyAndStripProxyContext(h, SECRET, NOW + 5_000)).toBe(true);
    expect(h['x-workspace-subdomain']).toBe('acme');
    expect(h['x-proxy-verified']).toBe('1');
    expect(h['x-proxy-signature']).toBeUndefined();
    expect(clientIpOf({ ip: '10.0.0.5', headers: h })).toBe('203.0.113.7');
  });

  const rejected: Array<[string, Record<string, string | undefined>]> = [
    [
      'no signature (direct API call)',
      { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'acme', 'x-client-ip': '1.2.3.4' },
    ],
    ['a tampered subdomain', signed({ 'x-workspace-subdomain': 'globex' })],
    ['a tampered client IP', signed({ 'x-client-ip': '6.6.6.6' })],
    ['a stale timestamp', signed({}, NOW - 120_000)],
    ['a different secret', signed({}, NOW, 'another-secret-another-secret-xx')],
  ];
  for (const [name, headers] of rejected) {
    it(`strips the context on ${name}`, () => {
      const h = { ...headers, 'x-proxy-verified': '1' }; // a forged marker is dropped too
      expect(verifyAndStripProxyContext(h, SECRET, NOW)).toBe(false);
      expect(h['x-workspace-kind']).toBeUndefined();
      expect(h['x-workspace-subdomain']).toBeUndefined();
      expect(h['x-client-ip']).toBeUndefined();
      expect(h['x-proxy-verified']).toBeUndefined();
      expect(clientIpOf({ ip: '10.0.0.5', headers: h })).toBe('10.0.0.5');
    });
  }

  it('never trusts X-Forwarded-For for the client IP', () => {
    expect(clientIpOf({ ip: '10.0.0.5', headers: { 'x-forwarded-for': '1.2.3.4' } })).toBe(
      '10.0.0.5',
    );
  });
});
