/**
 * Signed request context between the dashboard's /api proxy and the API.
 *
 * The proxy derives the workspace (from the Host header) and the browser's IP,
 * then signs them with PROXY_SHARED_SECRET (HMAC-SHA256 over the string built
 * here). The API keeps these headers only when the signature verifies and is
 * fresh; anything else is stripped, so a client that reaches the API directly
 * cannot claim a workspace or an IP.
 *
 * Pure (no crypto import) so the browser bundle can import this package safely;
 * each side computes the HMAC with its own runtime's crypto.
 */
export const PROXY_CONTEXT_HEADERS = {
  kind: 'x-workspace-kind',
  subdomain: 'x-workspace-subdomain',
  clientIp: 'x-client-ip',
  timestamp: 'x-proxy-ts',
  signature: 'x-proxy-signature',
  /** Set by the API itself after verification; any client-sent value is dropped. */
  verified: 'x-proxy-verified',
} as const;

/** How old (or how far in the future) a signed context may be, in ms. */
export const PROXY_CONTEXT_MAX_SKEW_MS = 60_000;

export interface ProxyContextFields {
  timestamp: string; // ms since epoch, as sent
  kind: string; // 'tenant' | 'admin' | ''
  subdomain: string; // '' when not a tenant host
  clientIp: string; // '' when unknown
}

/** The exact string both sides HMAC. Versioned so the format can evolve. */
export function proxyContextSigningInput(f: ProxyContextFields): string {
  return ['v1', f.timestamp, f.kind, f.subdomain, f.clientIp].join('\n');
}
