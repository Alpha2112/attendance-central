import { NextRequest, NextResponse } from 'next/server';
import { classifyHost } from '@/lib/host';
import { clientIpFrom, proxySharedSecret, signedContextHeaders } from '@/lib/proxy-signing';
import {
  DEVICE_TRUST_COOKIE,
  extractDeviceTrust,
  forwardsDeviceTrust,
  isSignInPath,
} from '@/lib/device-trust';

/**
 * Centralized API proxy. Forwards every /api/* dashboard call to the backend
 * (/api/v1/*), carrying the browser's Authorization bearer token so the API's
 * JwtAuthGuard can authenticate and authorize the request. One place to add
 * auth forwarding instead of 20+ per-route proxies.
 */
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

async function proxy(request: NextRequest, segments: string[]): Promise<NextResponse> {
  const search = request.nextUrl.search || '';
  const target = `${API_BASE}/api/v1/${segments.map(encodeURIComponent).join('/')}${search}`;
  const method = request.method;

  const headers: Record<string, string> = {};
  // Prefer an explicit Authorization header; otherwise lift the token from the
  // same-origin auth cookie so existing pages need no changes to their fetch calls.
  const auth = request.headers.get('authorization');
  const cookieToken = request.cookies.get('auth_token')?.value;
  if (auth) headers['Authorization'] = auth;
  else if (cookieToken) headers['Authorization'] = `Bearer ${cookieToken}`;

  // Carry the active workspace (from the host) so the backend scopes this request
  // to that tenant — a user acting inside a tenant workspace operates on that
  // tenant, and on the admin host a super admin is confined to their own tenant.
  // localhost / auth / landing send nothing, so behavior there is unchanged.
  //
  // The context (and the browser's IP, for per-user rate limits + audit) is
  // signed with PROXY_SHARED_SECRET; the API drops any it cannot verify, so a
  // client that reaches the API directly cannot claim a workspace or an IP.
  const workspace = classifyHost(request.headers.get('host'));
  const scoped = workspace.kind === 'tenant' || workspace.kind === 'admin';
  let secret: string;
  try {
    secret = proxySharedSecret();
  } catch {
    return NextResponse.json(
      { success: false, error: { code: 'PROXY_MISCONFIGURED', message: 'Service unavailable.' } },
      { status: 503 },
    );
  }
  Object.assign(
    headers,
    signedContextHeaders(
      {
        kind: scoped ? workspace.kind : '',
        subdomain: scoped ? (workspace.subdomain ?? '') : '',
        clientIp: clientIpFrom((n) => request.headers.get(n)),
      },
      secret,
    ),
  );

  // The browser's User-Agent, so "Your sessions" and the audit log name the real
  // browser instead of this proxy. Display-only (the browser's own claim, never
  // trusted for access decisions), so it is not part of the signed context.
  const userAgent = request.headers.get('user-agent');
  if (userAgent) headers['user-agent'] = userAgent.slice(0, 255);

  // "Remember this device": the HttpOnly cookie's secrets, for the auth calls
  // only (sign-in checks them; "Your sessions" marks this browser's device).
  const trustCookie = request.cookies.get(DEVICE_TRUST_COOKIE)?.value;
  if (trustCookie && forwardsDeviceTrust(segments)) {
    headers['x-device-trust'] = trustCookie.slice(0, 1000);
  }

  // Forward the browser's origin (the workspace host the user is actually on) so
  // the backend can build same-origin redirect URLs — e.g. the simulated payment
  // checkout/callback must stay on this host so the session cookie travels along.
  const host = request.headers.get('host');
  if (host) {
    const proto =
      request.headers.get('x-forwarded-proto') ||
      request.nextUrl.protocol.replace(':', '') ||
      'http';
    headers['x-dashboard-origin'] = `${proto}://${host}`;
  }

  let body: string | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const raw = await request.text();
    // Only forward a body + content-type when one actually exists. Sending an
    // empty body with content-type: application/json makes Fastify reject it
    // ("Body cannot be empty…"), which broke DELETE and other no-body requests.
    if (raw && raw.length > 0) {
      body = raw;
      headers['Content-Type'] = request.headers.get('content-type') || 'application/json';
    }
  }

  try {
    const res = await fetch(target, { method, headers, body, cache: 'no-store' });
    let text = await res.text();
    // A sign-in that remembered this browser: move the secret out of the body
    // (page scripts never see it) into the HttpOnly cookie.
    let cookie: ReturnType<typeof extractDeviceTrust>['cookie'] = null;
    if (method === 'POST' && res.ok && isSignInPath(segments)) {
      const proto =
        request.headers.get('x-forwarded-proto') || request.nextUrl.protocol.replace(':', '');
      ({ body: text, cookie } = extractDeviceTrust(text, {
        existing: trustCookie,
        host: request.headers.get('host'),
        secure: proto === 'https',
      }));
    }
    const out = new NextResponse(text, {
      status: res.status,
      headers: { 'content-type': res.headers.get('content-type') || 'application/json' },
    });
    if (cookie) out.cookies.set(cookie.name, cookie.value, cookie.options);
    return out;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Upstream request failed';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(request: NextRequest, ctx: Ctx) {
  return proxy(request, (await ctx.params).path);
}
export async function POST(request: NextRequest, ctx: Ctx) {
  return proxy(request, (await ctx.params).path);
}
export async function PUT(request: NextRequest, ctx: Ctx) {
  return proxy(request, (await ctx.params).path);
}
export async function PATCH(request: NextRequest, ctx: Ctx) {
  return proxy(request, (await ctx.params).path);
}
export async function DELETE(request: NextRequest, ctx: Ctx) {
  return proxy(request, (await ctx.params).path);
}
