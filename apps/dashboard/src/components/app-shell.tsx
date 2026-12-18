'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Sidebar } from './sidebar';
import { Header } from './header';
import { useAuth } from '@/lib/auth';
import { useEntitlements } from '@/lib/entitlements';
import { ForceChangePassword } from './force-change-password';
import { FullPageLoader } from './full-page-loader';
import { TenantWorkspaceGate } from './tenant-workspace-gate';
import { WorkspaceContextBanner } from './workspace-context-banner';
import { useHost } from '@/lib/use-host';
import { paymentCountdown } from '@/lib/next-payment';
import { ShieldAlert, AlertTriangle, X, Eye, LogOut, Clock } from 'lucide-react';

/** Maps a route to the permission required to view it (prefix match for details). */
const ROUTE_PERMISSIONS: Record<string, string> = {
  '/': 'dashboard.view',
  '/live': 'punches.view',
  '/punches': 'punches.view',
  '/sync': 'punches.manual_sync',
  '/mappings/import': 'mappings.bulk_import',
  '/devices': 'devices.view',
  '/mappings': 'mappings.view',
  '/organizations': 'organizations.view',
  '/integrations': 'integrations.view',
  '/recovery': 'deliveries.view',
  '/alerts': 'alerts.view',
  '/audit': 'audit.view',
  '/settings': 'settings.view',
  '/users': 'users.view',
  '/roles': 'roles.view',
  '/tenant-profile': 'organizations.view',
  '/security': 'security.view',
  '/tenants': 'tenants.manage',
  '/plans/requests': 'subscriptions.manage',
  '/plans': 'plans.view',
  '/billing': 'billing.view',
  '/platform/analytics': 'platform.analytics',
  '/platform/health': 'platform.health',
  '/platform/audit': 'platform.audit',
  '/platform/settings': 'platform.settings',
};

function requiredPermissionFor(pathname: string): string | null {
  if (ROUTE_PERMISSIONS[pathname]) return ROUTE_PERMISSIONS[pathname];
  // Longest matching prefix (e.g. /devices/123 -> devices.view).
  let best: string | null = null;
  let bestLen = -1;
  for (const [route, perm] of Object.entries(ROUTE_PERMISSIONS)) {
    if (route !== '/' && pathname.startsWith(route + '/') && route.length > bestLen) {
      best = perm;
      bestLen = route.length;
    }
  }
  return best;
}

function FullScreen({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-screen w-full items-center justify-center bg-background text-foreground">
      {children}
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, loading, can } = useAuth();
  const pathname = usePathname() || '/';
  const router = useRouter();
  const host = useHost();
  const isTenantHost = host.kind === 'tenant' && !!host.subdomain;

  // Mobile off-canvas navigation (below `md`). Hidden on desktop where the
  // sidebar is always in-flow. Auto-closes whenever the route changes.
  const [mobileNav, setMobileNav] = useState(false);
  useEffect(() => {
    setMobileNav(false);
  }, [pathname]);

  const isLoginRoute = pathname === '/login';
  // The landing host ('{apex}'/'www') renders the marketing page standalone.
  // Middleware rewrites '/' → '/landing', but usePathname() still reports '/',
  // so both are treated as the public landing on a landing host.
  const isLandingHome = host.kind === 'landing' && (pathname === '/' || pathname === '/landing');
  // Public (unauthenticated) routes render standalone, without the app shell:
  // login + the Phase 2 onboarding / account-recovery pages + the landing page.
  const isPublicRoute =
    isLoginRoute ||
    isLandingHome ||
    [
      '/register',
      '/verify-email',
      '/forgot-password',
      '/reset-password',
      '/accept-invite',
      '/payment/checkout',
      '/payment/callback',
      '/activate',
      '/landing',
      '/auth/callback',
    ].includes(pathname);

  // Redirect unauthenticated users to the login page (except on public routes).
  // Gated on host.ready so no redirect fires before the host is known (otherwise
  // a landing host would briefly bounce to /login on first paint).
  useEffect(() => {
    if (!host.ready) return;
    if (!loading && !user && !isPublicRoute) {
      router.replace('/login');
    }
    // A signed-in user has no reason to sit on a workspace's login page. The
    // central sign-in hosts (apex / www / auth) are different: their "/" is the
    // public homepage, and any session left there may belong to a workspace the
    // user has since signed out of, so the sign-in form must stay usable.
    const centralHost = host.kind === 'landing' || host.kind === 'auth';
    if (!loading && user && isLoginRoute && !centralHost) {
      router.replace('/');
    }
  }, [host.ready, host.kind, loading, user, isPublicRoute, isLoginRoute, router]);

  const required = requiredPermissionFor(pathname);
  const allowed = !required || can(required);

  // Build the shell content. (Tenant subdomain hosts wrap it in a workspace gate
  // below, so an unknown/suspended tenant is handled even on public routes.)
  let inner: React.ReactNode;
  if (isPublicRoute) {
    // Public pages render without the app shell (sidebar/header).
    inner = <>{children}</>;
  } else if (loading) {
    // Initial load / session validation — branded full-page loader only.
    inner = <FullPageLoader label="Loading" />;
  } else if (!user) {
    inner = <FullPageLoader label="Redirecting" />;
  } else if (user.mustChangePassword) {
    // First-login / reset password enforcement.
    inner = (
      <FullScreen>
        <ForceChangePassword />
      </FullScreen>
    );
  } else if (
    isTenantHost &&
    user.scope === 'TENANT' &&
    user.tenantSubdomain &&
    host.subdomain &&
    user.tenantSubdomain !== host.subdomain
  ) {
    // A tenant user may only enter their OWN workspace. Changing the host to
    // another tenant's subdomain is refused here (and every API call is tenant
    // scoped to the user regardless, so no cross-tenant data is reachable).
    inner = (
      <FullScreen>
        <div className="max-w-md mx-auto text-center space-y-4">
          <ShieldAlert className="h-12 w-12 mx-auto text-amber-500" />
          <h2 className="text-lg font-semibold text-foreground">Not your workspace</h2>
          <p className="text-sm text-muted-foreground">
            You don&rsquo;t have access to this workspace. Head to your own workspace to continue.
          </p>
          <button
            onClick={() => {
              const port = window.location.port ? `:${window.location.port}` : '';
              const root = window.location.hostname.split('.').slice(1).join('.');
              window.location.href = `${window.location.protocol}//${user.tenantSubdomain}.${root}${port}/`;
            }}
            className="inline-flex items-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90"
          >
            Go to my workspace
          </button>
        </div>
      </FullScreen>
    );
  } else {
    inner = (
      <div className="flex h-screen w-full overflow-hidden">
        <Sidebar
          hidePlatformAdmin={isTenantHost}
          mobileOpen={mobileNav}
          onMobileClose={() => setMobileNav(false)}
        />
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-background">
          <Header onMenuClick={() => setMobileNav(true)} />
          <WorkspaceContextBanner />
          <ImpersonationBanner />
          <SuspendedWorkspaceBanner />
          <TenantLimitBanner />
          <main className="flex-1 overflow-y-auto p-4 md:p-6 bg-background/50">
            {allowed ? (
              children
            ) : (
              <div className="max-w-md mx-auto mt-24 text-center space-y-3">
                <ShieldAlert className="h-12 w-12 mx-auto text-amber-500" />
                <h2 className="text-lg font-semibold text-foreground">Access Denied</h2>
                <p className="text-sm text-muted-foreground">
                  You don&rsquo;t have permission to view this page. Ask an administrator to grant
                  you the <code className="font-mono text-foreground">{required}</code> permission.
                </p>
              </div>
            )}
          </main>
          <PaymentCountdownFooter />
        </div>
      </div>
    );
  }

  // On a tenant subdomain, gate everything behind workspace resolution so an
  // unknown or suspended tenant shows a friendly page (even before sign-in).
  if (isTenantHost && host.subdomain) {
    return <TenantWorkspaceGate subdomain={host.subdomain}>{inner}</TenantWorkspaceGate>;
  }
  return <>{inner}</>;
}

/**
 * Global impersonation banner (Phase 6). While a platform admin is in a
 * read-only "view as tenant" session, this stays pinned to the top of every
 * page as a loud reminder, with a one-click "Stop" to end the session. It is the
 * source of truth (polls the server), so it appears even if the cached auth
 * principal is stale.
 */
function ImpersonationBanner() {
  const [info, setInfo] = useState<{ tenantId: number; tenantName?: string | null } | null>(null);
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/platform/impersonation/status', { cache: 'no-store' });
        if (!res.ok) return;
        const d = (await res.json()) as {
          impersonation?: { tenantId: number; tenantName?: string | null } | null;
        };
        if (active) setInfo(d.impersonation ?? null);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  if (!info) return null;

  const stop = async () => {
    setStopping(true);
    try {
      await fetch('/api/platform/impersonation/stop', { method: 'POST' });
    } catch {
      /* ignore */
    }
    // Reload so the principal (and all tenant-scoped data) resets to the admin.
    window.location.href = '/tenants';
  };

  return (
    <div className="shrink-0 bg-violet-600 text-white px-4 py-2 flex items-center gap-2 text-xs font-medium">
      <Eye className="h-4 w-4 shrink-0" />
      <span className="flex-1 truncate">
        Read-only support view — you are viewing{' '}
        <span className="font-semibold">{info.tenantName || `tenant #${info.tenantId}`}</span>.
        Changes are disabled.
      </span>
      <button
        onClick={stop}
        disabled={stopping}
        className="shrink-0 inline-flex items-center gap-1 rounded-md bg-white/15 hover:bg-white/25 px-2 py-1 font-semibold transition-colors disabled:opacity-60"
      >
        <LogOut className="h-3.5 w-3.5" />
        {stopping ? 'Exiting…' : 'Stop impersonation'}
      </button>
    </div>
  );
}

/**
 * Global limit/expiry banner (Phase 4). Shows a dismissible warning on every
 * page when the tenant is near/over a limit or the subscription is expiring.
 * Platform admins never see it.
 */
/**
 * Non-dismissable notice while the platform has suspended/archived the active
 * workspace. Shown to tenants AND to a platform admin working inside it (whose
 * writes go through as audited overrides). Payments can't lift a suspension, so
 * there's no "renew" call to action.
 */
function SuspendedWorkspaceBanner() {
  const { user } = useAuth();
  const { isSuspended } = useEntitlements();
  if (!isSuspended) return null;
  const isPlatform = (user as { scope?: string } | null)?.scope === 'PLATFORM';
  return (
    <div
      role="alert"
      className="shrink-0 bg-danger-500/10 border-b border-danger-500/30 px-4 py-2 flex items-center gap-2 text-xs text-danger-700 dark:text-danger-300"
    >
      <ShieldAlert className="h-4 w-4 shrink-0" />
      <span className="flex-1">
        {isPlatform
          ? 'This workspace is suspended. The tenant can only view data and its webhook delivery is held; your changes here are recorded as audited overrides.'
          : 'This workspace is suspended by the platform. You can view your data, but changes and webhook delivery are paused until it is reactivated — contact support.'}
      </span>
    </div>
  );
}

function TenantLimitBanner() {
  const { user } = useAuth();
  const { warnings: all, isSuspended } = useEntitlements();
  const [dismissed, setDismissed] = useState(false);
  // The suspension has its own banner; don't repeat it here.
  const warnings = isSuspended ? all.slice(1) : all;

  const isPlatform = !user || (user as { scope?: string }).scope === 'PLATFORM';
  if (isPlatform || dismissed || warnings.length === 0) return null;
  return (
    <div className="shrink-0 bg-amber-500/10 border-b border-amber-500/30 px-4 py-2 flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="flex-1 truncate">
        {warnings[0]}
        {warnings.length > 1 ? ` (+${warnings.length - 1} more)` : ''}
      </span>
      <Link href="/tenant-profile" className="underline font-medium shrink-0">
        View plan
      </Link>
      <button
        onClick={() => setDismissed(true)}
        aria-label="Dismiss"
        className="shrink-0 hover:opacity-70"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/**
 * Global next-payment countdown (footer). Pinned to the bottom of every
 * authenticated page for a tenant, it shows how long until the next expected
 * payment ("Next payment in 12 days", "Payment due today", "Payment overdue"),
 * rolling over on its own via a minute timer — no refresh needed. It fetches the
 * tenant's authoritative next-payment date from the server and hides itself
 * entirely when no recurring payment is due (free plan, cancelled, or no
 * subscription). Platform admins never see it, matching the limit banner.
 */
function PaymentCountdownFooter() {
  const { user } = useAuth();
  const { nextPayment: np } = useEntitlements();
  const [now, setNow] = useState(() => Date.now());
  const isPlatform = !user || (user as { scope?: string }).scope === 'PLATFORM';

  // Re-evaluate every minute so the day count rolls over without a page refresh.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  if (isPlatform) return null;
  const cd = paymentCountdown(np, new Date(now));
  if (cd.tone === 'none') return null;

  const toneCls =
    cd.tone === 'overdue'
      ? 'text-danger-600 dark:text-danger-400'
      : cd.tone === 'due'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-muted-foreground';
  const Icon = cd.tone === 'overdue' ? AlertTriangle : Clock;

  return (
    <footer className="shrink-0 border-t border-border/60 bg-card/40 px-4 py-1.5">
      <div className="flex items-center justify-end gap-1.5 text-[11px]">
        <Icon className={`h-3.5 w-3.5 shrink-0 ${toneCls}`} />
        <Link href="/billing" className={`font-medium hover:underline ${toneCls}`}>
          {cd.label}
        </Link>
      </div>
    </footer>
  );
}
