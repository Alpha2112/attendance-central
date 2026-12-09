'use client';

import React from 'react';
import { ArrowLeft, Loader2, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { useHost } from '@/lib/use-host';
import { useWorkspaceSwitch } from '@/lib/use-workspaces';

/**
 * A slim banner shown only when a PLATFORM admin is operating inside a tenant
 * workspace host. It keeps the privileged context explicit (the admin keeps
 * their own identity — this is NOT impersonation) and offers a one-click return
 * to the Platform Administration workspace via the authorized handoff.
 */
export function WorkspaceContextBanner() {
  const { user } = useAuth();
  const host = useHost();
  const { switchTo, switchingKey } = useWorkspaceSwitch();

  const isTenantHost = host.kind === 'tenant' && !!host.subdomain;
  if (!user || user.scope !== 'PLATFORM' || !isTenantHost) return null;

  return (
    <div className="flex items-center justify-between gap-3 border-b border-indigo-500/20 bg-indigo-500/10 px-4 py-1.5 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
        <span className="truncate text-foreground">
          <span className="font-semibold">Platform Admin</span>
          <span className="text-muted-foreground"> · accessing </span>
          <span className="font-semibold">{host.subdomain}</span>
          <span className="text-muted-foreground">&rsquo;s workspace</span>
        </span>
      </div>
      <button
        type="button"
        onClick={() => void switchTo({ kind: 'admin' }, 'admin')}
        disabled={switchingKey === 'admin'}
        className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-semibold text-indigo-600 outline-none hover:bg-indigo-500/10 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 dark:text-indigo-400"
      >
        {switchingKey === 'admin' ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <ArrowLeft className="h-3.5 w-3.5" />
        )}
        Return to Administration
      </button>
    </div>
  );
}
