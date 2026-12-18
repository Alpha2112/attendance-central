'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Laptop, Loader2, ShieldCheck, Smartphone } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { describeUserAgent, deviceLabel } from '@/lib/user-agent';

interface RememberedDevice {
  id: number;
  ip: string | null;
  userAgent: string | null;
  withMfa: boolean;
  rememberedAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  thisDevice: boolean;
}

async function call<T>(path: string, method: 'GET' | 'POST' = 'GET'): Promise<T> {
  const res = await fetch(path, { method, cache: 'no-store' });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || 'Something went wrong. Please try again.');
  return data as T;
}

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : '—');

/**
 * "Your sessions" → Remembered devices: browsers where "Remember this device"
 * was ticked at sign-in. They skip the two-step code (and are never flagged as
 * a new device) until the date shown. Forgetting one does not sign it out.
 * `reloadKey` changes when the page ended sessions (which forgets them all).
 */
export function RememberedDevices({ reloadKey = 0 }: { reloadKey?: number }) {
  const [list, setList] = useState<RememberedDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | 'all' | null>(null);
  const [confirming, setConfirming] = useState<number | 'all' | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await call<{ data: RememberedDevice[] }>('/api/auth/trusted-devices');
      setList(r.data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your remembered devices.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const forget = async (target: RememberedDevice | 'all') => {
    const key = target === 'all' ? 'all' : target.id;
    setBusy(key);
    setDone(null);
    try {
      if (target === 'all') {
        await call('/api/auth/trusted-devices/forget-all', 'POST');
        setDone('All devices have been forgotten. Each will ask for a code at its next sign-in.');
      } else {
        await call(`/api/auth/trusted-devices/${target.id}/forget`, 'POST');
        setDone(`${deviceLabel(target.userAgent)} has been forgotten.`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not forget that device.');
    } finally {
      setBusy(null);
      setConfirming(null);
      await load();
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1">
          <CardTitle className="text-sm">Remembered devices</CardTitle>
          <CardDescription className="text-xs">
            Browsers where you ticked “Remember this device”. They skip the two-step code until the
            date shown. Forgetting a device does not sign it out — end its sign-in above for that.
          </CardDescription>
        </div>
        {list &&
          list.length > 1 &&
          (confirming === 'all' ? (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="destructive"
                disabled={busy !== null}
                onClick={() => void forget('all')}
              >
                {busy === 'all' && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                Forget all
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
              onClick={() => setConfirming('all')}
            >
              Forget all
            </Button>
          ))}
      </CardHeader>
      <CardContent className="p-0">
        {(error || done) && (
          <div className="px-6 pb-3">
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
          </div>
        )}
        {!list && !error && (
          <p className="flex items-center gap-2 px-6 pb-4 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </p>
        )}
        {list && list.length === 0 && (
          <p className="px-6 pb-4 text-xs text-muted-foreground">
            No remembered devices. Tick “Remember this device for 30 days” when you sign in to skip
            the two-step code on that browser.
          </p>
        )}
        {list && list.length > 0 && (
          <ul className="divide-y divide-border border-t border-border">
            {list.map((d) => {
              const Icon = describeUserAgent(d.userAgent).mobile ? Smartphone : Laptop;
              return (
                <li key={d.id} className="flex items-start gap-3 px-6 py-4 text-xs">
                  <Icon className="h-5 w-5 mt-0.5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 font-semibold text-foreground">
                      {deviceLabel(d.userAgent)}
                      {d.thisDevice && <Badge>This browser</Badge>}
                      {d.withMfa && (
                        <Badge variant="secondary" className="gap-1">
                          <ShieldCheck className="h-3 w-3" /> Skips two-step code
                        </Badge>
                      )}
                    </div>
                    <p className="text-muted-foreground">
                      {d.ip ?? 'Unknown address'} · Remembered {day(d.rememberedAt)} · Last used{' '}
                      {day(d.lastUsedAt ?? d.rememberedAt)} · Until {day(d.expiresAt)}
                    </p>
                  </div>
                  {confirming === d.id ? (
                    <div className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={busy !== null}
                        onClick={() => void forget(d)}
                      >
                        {busy === d.id && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                        Forget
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
                      onClick={() => setConfirming(d.id)}
                    >
                      Forget
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
