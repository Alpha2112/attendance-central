import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { classifyHost } from './lib/host';

/**
 * Host-based routing (Tenant Workspaces Phase B).
 *
 * Classifies the inbound host and:
 *   - legacy / unknown host (incl. plain localhost) → passthrough, UNCHANGED.
 *   - landing (apex / www)                          → rewrite "/" to /landing.
 *   - admin / auth / tenant                         → passthrough + a trusted
 *     `x-host-kind` / `x-tenant-subdomain` request header for the app/proxy.
 *
 * It intentionally does NOT authorize or gate here — membership is enforced with
 * the authenticated principal (Phase C). This layer only routes and labels.
 */
export function middleware(req: NextRequest): NextResponse {
  const info = classifyHost(req.headers.get('host'));

  // Preserve today's behavior exactly for localhost and any unrecognized host.
  if (info.kind === 'legacy') return NextResponse.next();

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('x-host-kind', info.kind);
  if (info.subdomain) requestHeaders.set('x-tenant-subdomain', info.subdomain);

  if (info.kind === 'landing' && req.nextUrl.pathname === '/') {
    const url = req.nextUrl.clone();
    url.pathname = '/landing';
    return NextResponse.rewrite(url, { request: { headers: requestHeaders } });
  }

  return NextResponse.next({ request: { headers: requestHeaders } });
}

export const config = {
  // Run on page routes only; skip Next internals, the API proxy and static files.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/).*)'],
};
