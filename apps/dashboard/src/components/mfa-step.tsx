'use client';

import React, { useEffect, useState } from 'react';
import { KeyRound, Loader2, ShieldCheck } from 'lucide-react';
import { AuthenticatorSetup, RecoveryCodesList } from '@/components/authenticator-setup';
import type { AuthUser } from '@/lib/auth';

type Session = { token: string; user: AuthUser };

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || 'Something went wrong. Please try again.');
  return data as T;
}

/**
 * Second sign-in step for platform admins: set up an authenticator app the first
 * time (secret → code → recovery codes), then a code on every sign-in. Calls
 * `onSession` once the API issues the session, and `onDone` to continue.
 */
export function MfaStep({
  mode,
  challenge,
  onSession,
  onDone,
  onRestart,
  remember = false,
}: {
  /** "Remember this device" was ticked on the password step. */
  remember?: boolean;
  mode: 'enroll' | 'verify';
  challenge: string;
  onSession: (s: Session) => void;
  onDone: () => void;
  onRestart: () => void;
}) {
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recovery, setRecovery] = useState<string[] | null>(null);
  // Held until the recovery codes are acknowledged: adopting it earlier would
  // let the app leave /login (signed-in users are redirected) before they are saved.
  const [pending, setPending] = useState<Session | null>(null);
  const [saved, setSaved] = useState(false);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    if (mode !== 'enroll') return;
    let alive = true;
    post<{ secret: string; otpauthUri: string }>('/api/auth/mfa/enroll/start', { challenge })
      .then((r) => alive && setSetup(r))
      .catch((e: Error) => {
        if (!alive) return;
        setError(e.message);
        setExpired(true);
      });
    return () => {
      alive = false;
    };
  }, [mode, challenge]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'enroll') {
        const r = await post<Session & { recoveryCodes: string[] }>(
          '/api/auth/mfa/enroll/confirm',
          remember ? { challenge, code, remember: true } : { challenge, code },
        );
        setPending({ token: r.token, user: r.user });
        setRecovery(r.recoveryCodes);
      } else {
        onSession(
          await post<Session>(
            '/api/auth/mfa/verify',
            remember ? { challenge, code, remember: true } : { challenge, code },
          ),
        );
        onDone();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'That code is not valid.';
      setError(msg);
      if (/sign in again|expired/i.test(msg)) setExpired(true);
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  const box = 'space-y-3 rounded-2xl border border-border bg-card p-6 shadow-sm';
  const button =
    'w-full h-10 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 disabled:opacity-60 flex items-center justify-center gap-2';

  if (expired) {
    return (
      <div className={box}>
        <p className="text-sm text-red-500">{error || 'This sign-in has expired.'}</p>
        <button type="button" onClick={onRestart} className={button}>
          Sign in again
        </button>
      </div>
    );
  }

  // Enrollment finished: show the one-time recovery codes before continuing.
  if (recovery) {
    return (
      <div className={box}>
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <ShieldCheck className="h-4 w-4 text-emerald-600" /> Two-step verification is on
        </div>
        <p className="text-xs text-muted-foreground">
          Save these recovery codes somewhere safe (a password manager). Each one works once if you
          lose your phone. They will not be shown again.
        </p>
        <RecoveryCodesList codes={recovery} />
        <label className="flex items-center gap-2 text-xs text-foreground">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I
          have saved my recovery codes
        </label>
        <button
          type="button"
          disabled={!saved || !pending}
          onClick={() => {
            if (pending) onSession(pending);
            onDone();
          }}
          className={button}
        >
          Continue
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className={box}>
      <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <KeyRound className="h-4 w-4" />
        {mode === 'enroll' ? 'Set up two-step verification' : 'Two-step verification'}
      </div>

      {mode === 'enroll' ? (
        setup ? (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              This account needs two-step sign-in. Set up an authenticator app now — you will enter
              a code from it each time you sign in.
            </p>
            <AuthenticatorSetup secret={setup.secret} otpauthUri={setup.otpauthUri} />
          </div>
        ) : (
          <div className="flex justify-center py-4">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        )
      ) : (
        <p className="text-xs text-muted-foreground">
          Enter the 6-digit code from your authenticator app. Lost your phone? Enter one of your
          recovery codes instead.
        </p>
      )}

      <input
        value={code}
        onChange={(e) => setCode(e.target.value)}
        placeholder={mode === 'enroll' ? '123456' : '123456 or recovery code'}
        className="w-full h-10 rounded-lg border border-border bg-background px-3 text-sm tracking-widest"
        autoComplete="one-time-code"
        inputMode={mode === 'enroll' ? 'numeric' : 'text'}
        autoFocus
        required
      />
      {remember && (
        <p className="text-[11px] text-muted-foreground">
          This browser will be remembered for 30 days — you will not be asked for a code here until
          then.
        </p>
      )}
      {error && <p className="text-xs text-red-500">{error}</p>}
      <button type="submit" disabled={busy || (mode === 'enroll' && !setup)} className={button}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
        {mode === 'enroll' ? 'Turn on and sign in' : 'Verify'}
      </button>
      <button
        type="button"
        onClick={onRestart}
        className="w-full text-center text-[11px] underline text-muted-foreground hover:text-foreground"
      >
        Use a different account
      </button>
    </form>
  );
}
