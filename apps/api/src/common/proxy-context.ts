import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  PROXY_CONTEXT_HEADERS as H,
  PROXY_CONTEXT_MAX_SKEW_MS,
  proxyContextSigningInput,
  type ProxyContextFields,
} from '@attendance/contracts';

type Headers = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined): string =>
  String((Array.isArray(v) ? v[0] : v) ?? '').trim();

/** HMAC-SHA256 (hex) of the signed context — the dashboard proxy computes the same. */
export function signProxyContext(secret: string, f: ProxyContextFields): string {
  return createHmac('sha256', secret).update(proxyContextSigningInput(f)).digest('hex');
}

/**
 * Verifies the proxy's signed context and leaves only trustworthy headers:
 *
 *   - valid + fresh → keeps x-workspace-kind / x-workspace-subdomain / x-client-ip
 *     and marks the request `x-proxy-verified: 1`;
 *   - anything else (missing, forged, stale, tampered) → strips them all, so the
 *     request is treated as having no workspace and no proxy-reported IP.
 *
 * The signature/timestamp headers are always removed, and a client-sent
 * `x-proxy-verified` is always discarded first. Returns whether it verified.
 */
export function verifyAndStripProxyContext(
  headers: Headers,
  secret: string,
  now: number = Date.now(),
): boolean {
  delete headers[H.verified];
  const fields: ProxyContextFields = {
    timestamp: one(headers[H.timestamp]),
    kind: one(headers[H.kind]).toLowerCase(),
    subdomain: one(headers[H.subdomain]).toLowerCase(),
    clientIp: one(headers[H.clientIp]),
  };
  const sig = one(headers[H.signature]);
  delete headers[H.signature];
  delete headers[H.timestamp];

  let ok = false;
  const ts = Number(fields.timestamp);
  if (sig && secret && Number.isFinite(ts) && Math.abs(now - ts) <= PROXY_CONTEXT_MAX_SKEW_MS) {
    const expected = Buffer.from(signProxyContext(secret, fields));
    const given = Buffer.from(sig);
    ok = expected.length === given.length && timingSafeEqual(expected, given);
  }

  if (ok) {
    headers[H.verified] = '1';
  } else {
    delete headers[H.kind];
    delete headers[H.subdomain];
    delete headers[H.clientIp];
  }
  return ok;
}

/** The caller's IP: the proxy-reported browser IP when verified, else the socket peer. */
export function clientIpOf(req: { ip?: string; headers?: Headers }): string | null {
  const h = req.headers || {};
  if (one(h[H.verified]) === '1') {
    const ip = one(h[H.clientIp]);
    if (ip) return ip;
  }
  return req.ip || null;
}
