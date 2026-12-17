import { createHmac } from 'node:crypto';
import {
  PROXY_CONTEXT_HEADERS as H,
  proxyContextSigningInput,
  type ProxyContextFields,
} from '@attendance/contracts';
import { INSECURE_PROXY_SHARED_SECRET_DEFAULT } from '@attendance/config';

/**
 * Server-only: signs the workspace + browser-IP context the /api proxy forwards,
 * so the API can tell it came from this proxy (see apps/api common/proxy-context).
 */

/** The shared secret; fails closed in production (missing / dev default / short). */
export function proxySharedSecret(env: Record<string, string | undefined> = process.env): string {
  const secret = env.PROXY_SHARED_SECRET || INSECURE_PROXY_SHARED_SECRET_DEFAULT;
  if (
    env.NODE_ENV === 'production' &&
    (secret === INSECURE_PROXY_SHARED_SECRET_DEFAULT || secret.length < 32)
  ) {
    throw new Error('PROXY_SHARED_SECRET must be set to a strong value in production.');
  }
  return secret;
}

/**
 * The browser's IP as reported by the edge in front of this server. The header
 * is configurable (CLIENT_IP_HEADER, default x-forwarded-for); for
 * X-Forwarded-For the RIGHTMOST entry is used — the one appended by the nearest
 * trusted proxy — never the client-controlled leftmost one. Your edge proxy must
 * set or append it. Empty when unknown (local dev).
 */
export function clientIpFrom(
  get: (name: string) => string | null,
  env: Record<string, string | undefined> = process.env,
): string {
  const name = (env.CLIENT_IP_HEADER || 'x-forwarded-for').toLowerCase();
  const raw = get(name) || '';
  if (name === 'x-forwarded-for') {
    const parts = raw
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    return parts[parts.length - 1] ?? '';
  }
  return raw.trim();
}

/** The signed context headers to add to the upstream request. */
export function signedContextHeaders(
  ctx: { kind: string; subdomain: string; clientIp: string },
  secret: string,
  now: number = Date.now(),
): Record<string, string> {
  const fields: ProxyContextFields = {
    timestamp: String(now),
    kind: ctx.kind,
    subdomain: ctx.subdomain,
    clientIp: ctx.clientIp,
  };
  const sig = createHmac('sha256', secret).update(proxyContextSigningInput(fields)).digest('hex');
  const out: Record<string, string> = {
    [H.timestamp]: fields.timestamp,
    [H.signature]: sig,
  };
  if (ctx.kind) out[H.kind] = ctx.kind;
  if (ctx.subdomain) out[H.subdomain] = ctx.subdomain;
  if (ctx.clientIp) out[H.clientIp] = ctx.clientIp;
  return out;
}
