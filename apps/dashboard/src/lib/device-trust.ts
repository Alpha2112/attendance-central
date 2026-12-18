import { classifyHost, rootDomainOf } from './host';

/**
 * "Remember this device" cookie handling for the /api proxy.
 *
 * The API returns a remembered device's secret in the sign-in response
 * (`deviceTrust`). The proxy removes it from the body and keeps it in an
 * HttpOnly cookie that page scripts cannot read, sent only to /api/auth/*,
 * and forwards it to the API as `x-device-trust` on those calls.
 *
 * One browser can remember several accounts: the cookie holds up to
 * MAX_TOKENS secrets joined by "." (newest first). The API matches only the
 * signing-in account's own secret.
 */
export const DEVICE_TRUST_COOKIE = 'device_trust';
const MAX_TOKENS = 5;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** API paths whose response may carry a new secret. */
const SIGN_IN_PATHS = new Set(['auth/login', 'auth/mfa/verify', 'auth/mfa/enroll/confirm']);

export function isSignInPath(segments: string[]): boolean {
  return SIGN_IN_PATHS.has(segments.join('/'));
}

/** The cookie is forwarded on /api/auth/* only. */
export function forwardsDeviceTrust(segments: string[]): boolean {
  return segments[0] === 'auth';
}

export function parseTokens(value: string | null | undefined): string[] {
  return String(value ?? '')
    .split('.')
    .filter((t) => TOKEN_RE.test(t));
}

/** The new secret first, then the earlier ones (deduplicated, capped). */
export function mergeTokens(existing: string | null | undefined, added: string): string {
  return [added, ...parseTokens(existing).filter((t) => t !== added)]
    .slice(0, MAX_TOKENS)
    .join('.');
}

/**
 * The Domain the cookie is shared on: the workspace root (e.g. lvh.me) so the
 * central sign-in page and every workspace's own sign-in page see it. Host-only
 * on localhost-style hosts, where browsers refuse a Domain attribute.
 */
export function cookieDomainFor(host: string | null | undefined): string | null {
  const h = String(host ?? '').toLowerCase();
  if (!h || classifyHost(h).kind === 'legacy') return null;
  const root = rootDomainOf(h).replace(/:\d+$/, '');
  if (!root.includes('.') || root === 'localhost' || root.endsWith('.localhost')) return null;
  if (/^[\d.]+$/.test(root)) return null; // an IP address
  return root;
}

export interface TrustCookie {
  name: string;
  value: string;
  options: {
    httpOnly: true;
    sameSite: 'lax';
    secure: boolean;
    path: string;
    maxAge: number;
    domain?: string;
  };
}

/**
 * Takes `deviceTrust` out of a sign-in response body. Returns the body the
 * browser should see and, when a device was remembered, the cookie to set.
 */
export function extractDeviceTrust(
  bodyText: string,
  opts: { existing: string | null | undefined; host: string | null; secure: boolean },
): { body: string; cookie: TrustCookie | null } {
  let data: unknown;
  try {
    data = JSON.parse(bodyText);
  } catch {
    return { body: bodyText, cookie: null };
  }
  if (!data || typeof data !== 'object' || !('deviceTrust' in data)) {
    return { body: bodyText, cookie: null };
  }
  const { deviceTrust, ...rest } = data as {
    deviceTrust?: { token?: unknown; expiresAt?: unknown };
  } & Record<string, unknown>;
  const body = JSON.stringify(rest);
  const token = typeof deviceTrust?.token === 'string' ? deviceTrust.token : '';
  if (!TOKEN_RE.test(token)) return { body, cookie: null };
  const until = Date.parse(String(deviceTrust?.expiresAt ?? ''));
  const maxAge = Number.isFinite(until)
    ? Math.max(0, Math.floor((until - Date.now()) / 1000))
    : 30 * 24 * 60 * 60;
  const domain = cookieDomainFor(opts.host);
  return {
    body,
    cookie: {
      name: DEVICE_TRUST_COOKIE,
      value: mergeTokens(opts.existing, token),
      options: {
        httpOnly: true,
        sameSite: 'lax',
        secure: opts.secure,
        path: '/api/auth',
        maxAge,
        ...(domain ? { domain } : {}),
      },
    },
  };
}
