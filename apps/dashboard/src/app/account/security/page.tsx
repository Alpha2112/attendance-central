'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Smartphone,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AuthenticatorSetup, RecoveryCodesList } from '@/components/authenticator-setup';
import { useAuth, type AuthUser } from '@/lib/auth';

interface Status {
  enabled: boolean;
  enabledAt: string | null;
  requiredBy: 'platform' | 'workspace' | null;
  canDisable: boolean;
  /** A platform administrator's account. */
  isPlatform?: boolean;
  /** This platform administrator turned off their own two-step (opted out). */
  optedOut?: boolean;
  recoveryCodesLeft: number;
  recoveryCodesLow: boolean;
  lockedUntil: string | null;
  sessionVerified: boolean;
}

type Flow =
  | { kind: 'idle' }
  | { kind: 'verify-current'; purpose: 'replace' | 'codes' | 'disable' }
  | { kind: 'setup'; secret: string; otpauthUri: string; replacing: boolean }
  | { kind: 'codes'; codes: string[]; title: string };

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || 'Something went wrong. Please try again.');
  return data as T;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—');

/**
 * My account → Two-step sign-in. Turn it on (QR code), replace the authenticator,
 * generate new recovery codes, or turn it off when no policy requires it.
 * Changing it signs this account out of its other sessions; this browser gets a
 * fresh session straight away.
 */
export default function AccountSecurityPage() {
  const { adoptSession } = useAuth();
  const [status, setStatus] = useState<Status | null>(null);
  const [flow, setFlow] = useState<Flow>({ kind: 'idle' });
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await call<Status>('/api/auth/mfa/status'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your two-step sign-in status.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const reset = () => {
    setFlow({ kind: 'idle' });
    setCode('');
    setPassword('');
    setError(null);
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  const startSetup = (currentCode?: string) =>
    run(async () => {
      const r = await call<{ secret: string; otpauthUri: string }>(
        '/api/auth/mfa/authenticator/start',
        currentCode ? { currentCode } : {},
      );
      setCode('');
      setFlow({ kind: 'setup', ...r, replacing: !!currentCode });
    });

  const confirmSetup = (replacing: boolean) =>
    run(async () => {
      const r = await call<{ recoveryCodes: string[] | null; token: string; user: AuthUser }>(
        '/api/auth/mfa/authenticator/confirm',
        { code },
      );
      adoptSession(r.token, r.user); // other sessions were just signed out
      setCode('');
      await load();
      if (r.recoveryCodes) {
        setFlow({ kind: 'codes', codes: r.recoveryCodes, title: 'Save your recovery codes' });
      } else {
        setFlow({ kind: 'idle' });
        setDone(replacing ? 'Authenticator replaced.' : 'Two-step sign-in is on.');
      }
    });

  const verifyCurrent = (purpose: 'replace' | 'codes' | 'disable') =>
    run(async () => {
      if (purpose === 'replace') {
        await startSetup(code);
        return;
      }
      if (purpose === 'codes') {
        const r = await call<{ recoveryCodes: string[] }>('/api/auth/mfa/recovery-codes', {
          code,
        });
        setCode('');
        await load();
        setFlow({ kind: 'codes', codes: r.recoveryCodes, title: 'Your new recovery codes' });
        return;
      }
      const r = await call<{ token: string; user: AuthUser }>('/api/auth/mfa/disable', {
        password,
        code,
      });
      adoptSession(r.token, r.user);
      reset();
      await load();
      setDone('Two-step sign-in is off.');
    });

  if (!status) {
    return (
      <div className="flex justify-center py-16">
        {error ? (
          <p className="text-sm text-red-500">{error}</p>
        ) : (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        )}
      </div>
    );
  }

  const requiredText =
    status.requiredBy === 'platform'
      ? 'Required for platform administrators — you can still turn it off for your own account.'
      : status.requiredBy === 'workspace'
        ? 'Required by your workspace’s security policy.'
        : status.isPlatform && status.optedOut
          ? 'You turned it off for your account, so the platform requirement does not apply to you. Turning it on again ends that.'
          : 'Optional for your account — recommended.';

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
          <KeyRound className="h-5 w-5" /> Two-step sign-in
        </h1>
        <p className="text-xs text-muted-foreground">
          A code from an authenticator app on your phone, in addition to your password, each time
          you sign in.
        </p>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div className="space-y-1">
            <CardTitle className="text-sm flex items-center gap-2">
              {status.enabled ? (
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
              ) : (
                <ShieldOff className="h-4 w-4 text-muted-foreground" />
              )}
              Status
            </CardTitle>
            <CardDescription className="text-xs">{requiredText}</CardDescription>
          </div>
          <Badge variant={status.enabled ? 'default' : 'secondary'}>
            {status.enabled ? 'On' : 'Off'}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          {status.lockedUntil && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-amber-700 dark:text-amber-400">
              <Lock className="h-4 w-4 shrink-0" />
              Too many wrong codes. Two-step checks are locked until {when(status.lockedUntil)}.
            </div>
          )}
          {status.enabled ? (
            <div className="grid grid-cols-2 gap-2 text-muted-foreground">
              <div>
                Turned on
                <p className="text-foreground">{when(status.enabledAt)}</p>
              </div>
              <div>
                Recovery codes left
                <p
                  className={
                    status.recoveryCodesLow ? 'text-amber-600 font-semibold' : 'text-foreground'
                  }
                >
                  {status.recoveryCodesLeft} of 10
                </p>
              </div>
            </div>
          ) : (
            <p className="text-muted-foreground">
              {status.requiredBy
                ? 'You will be asked to set it up at your next sign-in — or set it up now.'
                : 'Turn it on to protect your account even if your password leaks.'}
            </p>
          )}
          {status.enabled && status.recoveryCodesLow && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              You are running low on recovery codes. Generate new ones and store them safely.
            </div>
          )}
          {done && (
            <p className="flex items-center gap-1 text-emerald-600">
              <CheckCircle2 className="h-4 w-4" /> {done}
            </p>
          )}
        </CardContent>
      </Card>

      {/* Actions */}
      {flow.kind === 'idle' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Manage</CardTitle>
            <CardDescription className="text-xs">
              Changes sign you out of your other browsers and devices.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {!status.enabled ? (
              <Button size="sm" disabled={busy} onClick={() => void startSetup()}>
                <Smartphone className="h-4 w-4 mr-1" /> Set up authenticator app
              </Button>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setFlow({ kind: 'verify-current', purpose: 'replace' })}
                >
                  <Smartphone className="h-4 w-4 mr-1" /> Replace authenticator (new phone)
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setFlow({ kind: 'verify-current', purpose: 'codes' })}
                >
                  <RefreshCw className="h-4 w-4 mr-1" /> New recovery codes
                </Button>
                {status.canDisable && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-red-600"
                    onClick={() => setFlow({ kind: 'verify-current', purpose: 'disable' })}
                  >
                    <ShieldOff className="h-4 w-4 mr-1" /> Turn off
                  </Button>
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}

      {flow.kind === 'verify-current' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">
              {flow.purpose === 'replace'
                ? 'Replace your authenticator'
                : flow.purpose === 'codes'
                  ? 'Generate new recovery codes'
                  : 'Turn off two-step sign-in'}
            </CardTitle>
            <CardDescription className="text-xs">
              {flow.purpose === 'replace'
                ? 'Enter a code from your current app (or a recovery code if you lost the phone). Your current app keeps working until the new one is confirmed.'
                : flow.purpose === 'codes'
                  ? 'Enter a code from your authenticator app. Your old recovery codes stop working.'
                  : 'Confirm with your password and a code. Your account will be protected by your password only.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void verifyCurrent(flow.purpose);
              }}
            >
              {flow.purpose === 'disable' && status.isPlatform && status.requiredBy === 'platform' && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>
                    You are a platform administrator. Turning this off exempts your account from the
                    platform requirement: you will sign in with your password only. Other
                    administrators are not affected, and you can’t change two-step settings for
                    others until you turn it on again.
                  </span>
                </div>
              )}
              {flow.purpose === 'disable' && (
                <Input
                  type="password"
                  placeholder="Your password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
              )}
              <Input
                placeholder={flow.purpose === 'replace' ? '123456 or recovery code' : '123456'}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="one-time-code"
                autoFocus
                required
              />
              {error && <p className="text-xs text-red-500">{error}</p>}
              <div className="flex gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={busy}
                  variant={flow.purpose === 'disable' ? 'destructive' : 'default'}
                >
                  {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                  Continue
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={reset}>
                  Cancel
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {flow.kind === 'setup' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">
              {flow.replacing ? 'Add your new authenticator' : 'Set up your authenticator app'}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void confirmSetup(flow.replacing);
              }}
            >
              <AuthenticatorSetup secret={flow.secret} otpauthUri={flow.otpauthUri} />
              <Input
                placeholder="123456"
                inputMode="numeric"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="one-time-code"
                autoFocus
                required
              />
              {error && <p className="text-xs text-red-500">{error}</p>}
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={busy}>
                  {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                  {flow.replacing ? 'Replace authenticator' : 'Turn on'}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={reset}>
                  Cancel
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {flow.kind === 'codes' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{flow.title}</CardTitle>
            <CardDescription className="text-xs">
              Each code works once if you lose your phone. Store them in a password manager — they
              will not be shown again.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <RecoveryCodesList codes={flow.codes} />
            <Button size="sm" onClick={reset}>
              I have saved them
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
