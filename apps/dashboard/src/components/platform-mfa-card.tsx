'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { KeyRound, Loader2, Lock } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

interface PlatformMfa {
  required: boolean;
  lockedByServer: boolean;
  actorVerified: boolean;
  admins: Array<{
    id: number;
    email: string;
    fullName: string;
    mfaEnabled: boolean;
    /** Turned off their own two-step: exempt from this requirement. */
    optedOut?: boolean;
  }>;
}

/**
 * Platform Settings → Two-step sign-in for platform administrators. Off by
 * default; locked on when the server sets PLATFORM_MFA_REQUIRED=true.
 */
export function PlatformMfaCard() {
  const [data, setData] = useState<PlatformMfa | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/security/platform-mfa', { cache: 'no-store' });
    const d = await res.json().catch(() => null);
    if (res.ok) setData(d);
    else setError(d?.error?.message || 'Could not load two-step sign-in settings.');
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (required: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/security/platform-mfa', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ required }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw new Error(d?.error?.message || 'Could not save.');
      setData(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1">
          <CardTitle className="text-sm flex items-center gap-2">
            <KeyRound className="h-4 w-4" /> Two-step sign-in for platform administrators
          </CardTitle>
          <CardDescription className="text-xs">
            Platform administrators sign in with their password and a code from an authenticator
            app. Workspaces set their own rule on their Security page.
          </CardDescription>
        </div>
        {data && (
          <Badge variant={data.required ? 'success' : 'warning'}>
            {data.required ? 'Required' : 'Not required'}
          </Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        {!data ? (
          error ? (
            <p className="text-red-500">{error}</p>
          ) : (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          )
        ) : (
          <>
            {data.lockedByServer ? (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Lock className="h-4 w-4" /> Fixed on by the server configuration
                (PLATFORM_MFA_REQUIRED=true).
              </p>
            ) : !data.actorVerified ? (
              <p className="text-amber-600">
                Sign in with two-step sign-in to change this.{' '}
                <Link href="/account/security" className="underline">
                  My two-step sign-in
                </Link>
              </p>
            ) : (
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant={data.required ? 'outline' : 'default'}
                  disabled={busy}
                  onClick={() => void toggle(!data.required)}
                >
                  {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                  {data.required ? 'Stop requiring it' : 'Require it'}
                </Button>
                {data.required ? null : (
                  <span className="text-amber-600">
                    Not recommended: platform administrators can open every workspace.
                  </span>
                )}
              </div>
            )}
            {error && <p className="text-red-500">{error}</p>}
            <div>
              <p className="mb-1 font-medium text-foreground">Platform administrators</p>
              <ul className="divide-y divide-border/60 rounded-lg border border-border">
                {data.admins.map((a) => (
                  <li key={a.id} className="flex items-center justify-between px-3 py-2">
                    <span>
                      <span className="text-foreground">{a.fullName}</span>{' '}
                      <span className="text-muted-foreground">{a.email}</span>
                    </span>
                    <Badge
                      variant={a.mfaEnabled ? 'success' : 'warning'}
                      title={
                        a.optedOut
                          ? 'Turned off their own two-step sign-in; signs in with a password only'
                          : undefined
                      }
                    >
                      {a.mfaEnabled ? 'On' : a.optedOut ? 'Turned off (opted out)' : 'Not set up'}
                    </Badge>
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
