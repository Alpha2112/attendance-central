'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { FullPageLoader } from '@/components/full-page-loader';

/**
 * Cross-subdomain sign-in callback (Phase C). Exchanges the one-time handoff
 * ticket for a session scoped to THIS host, then enters the workspace. The
 * ticket is read from the URL (not useSearchParams) so no Suspense boundary is
 * needed, and it is single-use + short-lived on the server.
 */
// A handoff ticket is single-use. React Strict Mode (dev) mounts effects twice,
// which would consume the ticket on the first run and fail the second; this
// module-level guard ensures each ticket is exchanged exactly once across remounts.
const exchangedTickets = new Set<string>();

export default function AuthCallbackPage() {
  const { adoptSession } = useAuth();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ticket = new URLSearchParams(window.location.search).get('ticket');
    if (!ticket) {
      router.replace('/login');
      return;
    }
    if (exchangedTickets.has(ticket)) return; // already being exchanged (Strict Mode)
    exchangedTickets.add(ticket);
    (async () => {
      try {
        const res = await fetch('/api/auth/handoff/exchange', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || 'This sign-in link has expired.');
        adoptSession(data.token, data.user);
        router.replace('/');
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Sign-in failed.');
        setTimeout(() => router.replace('/login'), 2000);
      }
    })();
  }, [adoptSession, router]);

  if (error) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background p-6 text-foreground">
        <div className="max-w-sm text-center space-y-3">
          <AlertCircle className="mx-auto h-10 w-10 text-amber-500" />
          <h1 className="text-lg font-semibold">Couldn&rsquo;t complete sign-in</h1>
          <p className="text-sm text-muted-foreground">{error}</p>
          <p className="text-xs text-muted-foreground">Redirecting you to sign in…</p>
        </div>
      </div>
    );
  }
  return <FullPageLoader label="Signing you in" />;
}
