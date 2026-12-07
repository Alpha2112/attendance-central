'use client';

import React, { useEffect, useState } from 'react';
import { Building2, PauseCircle } from 'lucide-react';
import { FullPageLoader } from './full-page-loader';

interface WorkspaceInfo {
  exists: boolean;
  name?: string;
  status?: string;
  subdomain?: string | null;
}

type GateState = 'loading' | 'ok' | 'notfound' | 'unavailable';

/** Statuses under which a tenant workspace is reachable. */
const REACHABLE = new Set(['ACTIVE', 'PENDING']);

function FullScreenMessage({
  icon: Icon,
  title,
  message,
  tone,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  message: string;
  tone: 'muted' | 'warning';
}) {
  return (
    <div className="flex h-screen w-full items-center justify-center bg-background p-6 text-foreground">
      <div className="max-w-md text-center space-y-4">
        <div
          className={`mx-auto flex h-14 w-14 items-center justify-center rounded-2xl ${
            tone === 'warning' ? 'bg-amber-500/10 text-amber-500' : 'bg-muted text-muted-foreground'
          }`}
        >
          <Icon className="h-7 w-7" />
        </div>
        <h1 className="text-xl font-bold tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground leading-relaxed">{message}</p>
      </div>
    </div>
  );
}

/**
 * Gates a tenant subdomain host (Tenant Workspaces Phase B). Before anything
 * else renders, it resolves the workspace via the public endpoint and shows a
 * friendly page for an unknown or suspended tenant — even to signed-out
 * visitors. On a reachable workspace it renders its children (the normal app).
 * It fails open on a transient API error so a hiccup never hard-blocks a real
 * tenant.
 */
export function TenantWorkspaceGate({
  subdomain,
  children,
}: {
  subdomain: string;
  children: React.ReactNode;
}) {
  const [state, setState] = useState<GateState>('loading');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch(
          `/api/public/workspace?subdomain=${encodeURIComponent(subdomain)}`,
          {
            cache: 'no-store',
          },
        );
        const d = (await res.json()) as WorkspaceInfo;
        if (!active) return;
        if (!d.exists) {
          setState('notfound');
          return;
        }
        setState(REACHABLE.has((d.status || '').toUpperCase()) ? 'ok' : 'unavailable');
      } catch {
        if (active) setState('ok'); // fail open — never hard-block on an API hiccup
      }
    })();
    return () => {
      active = false;
    };
  }, [subdomain]);

  if (state === 'loading') return <FullPageLoader label="Loading workspace" />;
  if (state === 'notfound') {
    return (
      <FullScreenMessage
        icon={Building2}
        tone="muted"
        title="Workspace not found"
        message={`There's no workspace at “${subdomain}”. Check the address, or contact your administrator for the correct link.`}
      />
    );
  }
  if (state === 'unavailable') {
    return (
      <FullScreenMessage
        icon={PauseCircle}
        tone="warning"
        title="Workspace unavailable"
        message="This workspace is currently suspended or inactive. Please contact your administrator or our support team."
      />
    );
  }
  return <>{children}</>;
}
