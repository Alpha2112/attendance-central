'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Globe,
  Laptop,
  Loader2,
  LogOut,
  MonitorSmartphone,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { RememberedDevices } from '@/components/remembered-devices';
import { describeUserAgent, deviceLabel, workspaceLabel } from '@/lib/user-agent';

interface SignIn {
  id: number;
  ip: string | null;
  userAgent: string | null;
  mfa: boolean;
  newDevice: boolean;
  signedInAt: string;
  lastSeenAt: string;
  expiresAt: string;
  workspaces: string[];
  current: boolean;
}

async function call<T>(path: string, method: 'GET' | 'POST' = 'GET'): Promise<T> {
  const res = await fetch(path, { method, cache: 'no-store' });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || 'Something went wrong. Please try again.');
  return data as T;
}

const when = (iso: string) => (iso ? new Date(iso).toLocaleString() : '—');

function ago(iso: string): string {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 90) return 'Active now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return when(iso);
}

/**
 * My account → Your sessions. Every sign-in of this account that is still
 * live: the device, where it signed in from and when it was last used. A
 * sign-in covers the main site and every workspace opened from it; ending it
 * signs that device out of all of them.
 */
export default function AccountSessionsPage() {
  const { logout } = useAuth();
  const [list, setList] = useState<SignIn[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | 'others' | null>(null);
  const [confirming, setConfirming] = useState<number | 'others' | null>(null);
  // Signing out other sign-ins also forgets remembered devices: reload them.
  const [devicesKey, setDevicesKey] = useState(0);

  const load = useCallback(async () => {
    try {
      const r = await call<{ data: SignIn[] }>('/api/auth/sessions');
      setList(r.data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your sessions.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const endOne = async (s: SignIn) => {
    if (s.current) return void logout();
    setBusy(s.id);
    setDone(null);
    try {
      await call(`/api/auth/sessions/${s.id}/end`, 'POST');
      setDone(`${deviceLabel(s.userAgent)} has been signed out.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not end that sign-in.');
    } finally {
      setBusy(null);
      setConfirming(null);
      await load();
    }
  };

  const endOthers = async () => {
    setBusy('others');
    setDone(null);
    try {
      const r = await call<{ ended: number }>('/api/auth/sessions/others/end', 'POST');
      setDone(
        r.ended
          ? 'Your other sign-ins have been signed out.'
          : 'There were no other sign-ins to end.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not sign out your other sign-ins.');
    } finally {
      setBusy(null);
      setConfirming(null);
      setDevicesKey((k) => k + 1);
      await load();
    }
  };

  const others = list?.filter((s) => !s.current).length ?? 0;

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <MonitorSmartphone className="h-5 w-5" /> Your sessions
          </h1>
          <p className="text-xs text-muted-foreground">
            Browsers and devices where your account is signed in. A sign-in covers the main site and
            every workspace opened from it. If you don’t recognise one, end it and change your
            password.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void load()} aria-label="Refresh">
          <RefreshCw className="h-4 w-4" />
        </Button>
      </div>

      {error && (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      )}
      {done && (
        <p className="flex items-center gap-1 text-xs text-emerald-600">
          <CheckCircle2 className="h-4 w-4" /> {done}
        </p>
      )}

      {!list && !error && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading your sessions…
        </p>
      )}

      {list && (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div className="space-y-1">
              <CardTitle className="text-sm">
                {list.length} active sign-in{list.length === 1 ? '' : 's'}
              </CardTitle>
              <CardDescription className="text-xs">Most recently used first.</CardDescription>
            </div>
            {others > 0 &&
              (confirming === 'others' ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    Sign out {others} other sign-in{others === 1 ? '' : 's'} and forget remembered
                    devices?
                  </span>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy !== null}
                    onClick={() => void endOthers()}
                  >
                    {busy === 'others' && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                    Sign them out
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => setConfirming('others')}
                >
                  <LogOut className="h-4 w-4 mr-1" /> Sign out other sign-ins
                </Button>
              ))}
          </CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y divide-border">
              {list.map((s) => {
                const d = describeUserAgent(s.userAgent);
                const Icon = d.mobile ? Smartphone : Laptop;
                return (
                  <li key={s.id} className="flex items-start gap-3 px-6 py-4 text-xs">
                    <Icon className="h-5 w-5 mt-0.5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 font-semibold text-foreground">
                        {deviceLabel(s.userAgent)}
                        {s.current && <Badge>This browser</Badge>}
                        {s.newDevice && (
                          <Badge
                            variant="outline"
                            className="border-amber-500/50 text-amber-700 dark:text-amber-400"
                            title="First sign-in from this browser and system. We emailed you about it."
                          >
                            New device
                          </Badge>
                        )}
                        {s.mfa && (
                          <Badge variant="secondary" className="gap-1">
                            <ShieldCheck className="h-3 w-3" /> Two-step
                          </Badge>
                        )}
                      </div>
                      <p className="text-muted-foreground">
                        {s.ip ?? 'Unknown address'} · Signed in {when(s.signedInAt)} ·{' '}
                        <span className={s.current ? 'text-emerald-600' : undefined}>
                          {s.current ? 'Active now' : ago(s.lastSeenAt)}
                        </span>
                      </p>
                      {s.workspaces.length > 0 && (
                        <p className="flex flex-wrap items-center gap-1 text-muted-foreground">
                          <Globe className="h-3 w-3" /> Workspaces:{' '}
                          {s.workspaces.map(workspaceLabel).join(', ')}
                        </p>
                      )}
                    </div>
                    {confirming === s.id ? (
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={busy !== null}
                          onClick={() => void endOne(s)}
                        >
                          {busy === s.id && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                          {s.current ? 'Sign out' : 'End'}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy !== null}
                        onClick={() => setConfirming(s.id)}
                      >
                        {s.current ? 'Sign out' : 'End sign-in'}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      <RememberedDevices reloadKey={devicesKey} />
    </div>
  );
}
