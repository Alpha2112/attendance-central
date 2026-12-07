'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Layers, Loader2, LogIn } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { classifyHost, rootDomainOf } from '@/lib/host';

/**
 * After a central sign-in on a non-legacy host, hand the session off to the
 * user's destination workspace (their tenant subdomain, or the admin host).
 * Returns true when it redirected away. On plain localhost this is a no-op.
 */
async function handoffToWorkspace(): Promise<boolean> {
  const info = classifyHost(window.location.host);
  if (info.kind === 'legacy') return false;
  try {
    const res = await fetch('/api/auth/handoff', { method: 'POST' });
    if (!res.ok) return false;
    const { ticket, destination } = (await res.json()) as {
      ticket: string;
      destination: { kind: 'admin' | 'tenant' | 'legacy'; subdomain: string | null };
    };
    const label = destination.kind === 'admin' ? 'admin' : destination.subdomain;
    if (!label) return false; // legacy fallback → stay on this host
    const root = rootDomainOf(window.location.host);
    const destHost = `${label}.${root}`;
    if (destHost === window.location.hostname) return false; // already home
    const port = window.location.port ? `:${window.location.port}` : '';
    window.location.href = `${window.location.protocol}//${destHost}${port}/auth/callback?ticket=${encodeURIComponent(
      ticket,
    )}`;
    return true;
  } catch {
    return false;
  }
}

export default function LoginPage() {
  const { login } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resent, setResent] = useState(false);

  const needsVerification = !!error && /verify your email/i.test(error);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResent(false);
    setSubmitting(true);
    try {
      await login(email, password);
      // On a tenant/admin/auth host, hand the session to the right workspace.
      const redirected = await handoffToWorkspace();
      if (!redirected) router.replace('/');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const resend = async () => {
    try {
      await fetch('/api/onboarding/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
    } catch {
      /* generic — always report sent */
    }
    setResent(true);
  };

  return (
    <div className="flex h-screen w-full items-center justify-center bg-muted/30 px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
            <Layers className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-foreground">
              Techive Control Plane
            </h1>
            <p className="text-xs text-muted-foreground">Sign in to the Attendance Platform</p>
          </div>
        </div>

        <form
          onSubmit={submit}
          className="space-y-3 rounded-2xl border border-border bg-card p-6 shadow-sm"
        >
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              className="w-full h-10 rounded-lg border border-border bg-background px-3 text-sm"
              autoComplete="username"
              required
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Password</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full h-10 rounded-lg border border-border bg-background px-3 text-sm"
              autoComplete="current-password"
              required
            />
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          {needsVerification &&
            (resent ? (
              <p className="text-xs text-emerald-600">
                If that account needs verification, a new link has been sent.
              </p>
            ) : (
              <button
                type="button"
                onClick={resend}
                className="text-xs underline text-muted-foreground hover:text-foreground"
              >
                Resend verification email
              </button>
            ))}
          <button
            type="submit"
            disabled={submitting}
            className="w-full h-10 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 disabled:opacity-60 flex items-center justify-center gap-2"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <LogIn className="h-4 w-4" />
            )}
            Sign in
          </button>
          <div className="flex items-center justify-between pt-1 text-[11px] text-muted-foreground">
            <Link href="/forgot-password" className="underline hover:text-foreground">
              Forgot password?
            </Link>
            <Link href="/register" className="underline hover:text-foreground">
              Create an account
            </Link>
          </div>
        </form>
        <p className="mt-4 text-center text-[11px] text-muted-foreground">
          Protected area. Access is governed by your assigned role.
        </p>
      </div>
    </div>
  );
}
