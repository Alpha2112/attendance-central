'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Loader2, ShieldCheck, Signature, Layers } from 'lucide-react';
import { AUTH_NOTICE_KEY, forgetLocalSession, useAuth } from '@/lib/auth';
import { MfaStep } from '@/components/mfa-step';
import { classifyHost, rootDomainOf, type HostKind } from '@/lib/host';
import { Brand, PublicShell, ThemeToggle, useHomeHref } from '@/components/marketing/site-chrome';
import { PasswordInput, TenantField, EMAIL_RE } from '@/components/tenant-form/tenant-form';

/**
 * Asks the API for a handoff ticket to the signed-in user's destination
 * workspace (their tenant subdomain, or the admin host) and returns the
 * callback URL on that host — or null when there is nowhere else to go
 * (plain localhost, already home, or the request failed).
 */
async function handoffUrl(): Promise<string | null> {
  const info = classifyHost(window.location.host);
  if (info.kind === 'legacy') return null;
  try {
    const res = await fetch('/api/auth/handoff', { method: 'POST' });
    if (!res.ok) return null;
    const { ticket, destination } = (await res.json()) as {
      ticket: string;
      destination: { kind: 'admin' | 'tenant' | 'legacy'; subdomain: string | null };
    };
    const label = destination.kind === 'admin' ? 'admin' : destination.subdomain;
    if (!label) return null; // legacy fallback → stay on this host
    const root = rootDomainOf(window.location.host);
    const destHost = `${label}.${root}`;
    if (destHost === window.location.hostname) return null; // already home
    const port = window.location.port ? `:${window.location.port}` : '';
    return `${window.location.protocol}//${destHost}${port}/auth/callback?ticket=${encodeURIComponent(
      ticket,
    )}`;
  } catch {
    return null;
  }
}

/** Which sign-in page this is — only changes the wording, never who may sign in. */
function useSignInContext(): {
  kind: HostKind | null;
  workspaceName: string | null;
  registerHref: string;
} {
  const homeHref = useHomeHref();
  const [kind, setKind] = useState<HostKind | null>(null);
  const [workspaceName, setWorkspaceName] = useState<string | null>(null);
  useEffect(() => {
    const info = classifyHost(window.location.host);
    setKind(info.kind);
    if (info.kind === 'tenant' && info.subdomain) {
      fetch(`/api/public/workspace?subdomain=${encodeURIComponent(info.subdomain)}`, {
        cache: 'no-store',
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { exists?: boolean; name?: string } | null) => {
          if (d?.exists && d.name) setWorkspaceName(d.name);
        })
        .catch(() => undefined);
    }
  }, []);
  // Registration lives on the public site, not inside a tenant workspace.
  const registerHref = kind === 'tenant' ? `${homeHref.replace(/\/$/, '')}/register` : '/register';
  return { kind, workspaceName, registerHref };
}

export default function LoginPage() {
  const { login, adoptSession } = useAuth();
  const [mfa, setMfa] = useState<{ mode: 'enroll' | 'verify'; challenge: string } | null>(null);
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resent, setResent] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [capsLock, setCapsLock] = useState(false);
  const [remember, setRemember] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const { kind, workspaceName, registerHref } = useSignInContext();

  // A session refused on this host (see AuthProvider.refresh) leaves a note.
  useEffect(() => {
    try {
      const n = sessionStorage.getItem(AUTH_NOTICE_KEY);
      if (n) {
        sessionStorage.removeItem(AUTH_NOTICE_KEY);
        setNotice(n);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const needsVerification = !!error && /verify your email/i.test(error);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const errs: typeof fieldErrors = {};
    if (!EMAIL_RE.test(email.trim())) errs.email = 'Enter the email address you sign in with.';
    if (!password) errs.password = 'Enter your password.';
    setFieldErrors(errs);
    if (errs.email) return emailRef.current?.focus();
    if (errs.password) return passwordRef.current?.focus();

    setError(null);
    setResent(false);
    setSubmitting(true);
    setNotice(null);
    try {
      // The API only accepts accounts that belong to this page's workspace
      // (a tenant's own members on its page, platform admins on the admin
      // page); everyone is accepted on the central sign-in page.
      const outcome = await login(email.trim(), password, remember);
      if (outcome.kind === 'mfa') {
        // Two-step sign-in: the second step completes the sign-in.
        setPassword('');
        setMfa({ mode: outcome.mode, challenge: outcome.challenge });
        return;
      }
      await enterWorkspace();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Sign-in failed. Please try again.');
      setPassword('');
      passwordRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  // On a tenant/admin/auth host, hand the session to the right workspace.
  const enterWorkspace = async () => {
    const url = await handoffUrl();
    if (url) {
      // The central sign-in hosts (apex / www / auth) only broker the sign-in:
      // the workspace receives its own session through the one-time ticket, so
      // drop this host's copy. Otherwise signing out of the workspace would
      // leave a live session here, and this sign-in page would bounce away.
      const here = classifyHost(window.location.host).kind;
      if (here === 'landing' || here === 'auth') forgetLocalSession();
      window.location.href = url;
    } else router.replace('/');
  };

  const resend = async () => {
    try {
      await fetch('/api/onboarding/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
    } catch {
      /* generic — always report sent */
    }
    setResent(true);
  };

  const heading =
    kind === 'admin'
      ? 'Platform administration'
      : workspaceName
        ? `Sign in to ${workspaceName}`
        : 'Welcome back';
  const subheading =
    kind === 'admin'
      ? 'For platform administrators only. Two-step sign-in is required.'
      : workspaceName
        ? 'Use the account your organization created for you.'
        : 'Sign in to your organization’s workspace.';

  return (
    <PublicShell>
      <div className="grid min-h-full lg:grid-cols-[1fr_minmax(0,0.9fr)]">
        {/* Form column */}
        <div className="flex min-h-screen flex-col px-5 py-6 sm:px-10">
          <div className="flex items-center justify-between">
            <Brand href={kind === 'tenant' || kind === 'admin' ? undefined : '/'} />
            <ThemeToggle />
          </div>

          <main
            id="main"
            className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-10"
          >
            {mfa ? (
              <div className="animate-in fade-in slide-in-from-bottom-2 duration-300">
                <MfaStep
                  mode={mfa.mode}
                  challenge={mfa.challenge}
                  remember={remember}
                  onSession={(r) => adoptSession(r.token, r.user)}
                  onDone={() => void enterWorkspace()}
                  onRestart={() => {
                    setMfa(null);
                    setError(null);
                  }}
                />
              </div>
            ) : (
              <div className="animate-in fade-in slide-in-from-bottom-2 duration-500">
                <h1 className="text-[28px] font-semibold tracking-tight text-foreground">
                  {heading}
                </h1>
                <p className="mt-2 text-sm text-muted-foreground">{subheading}</p>

                <form
                  onSubmit={submit}
                  noValidate
                  className="mt-8 space-y-4"
                  aria-describedby="signin-status"
                >
                  <TenantFieldWithRef
                    inputRef={emailRef}
                    label="Email"
                    type="email"
                    value={email}
                    onChange={(v) => {
                      setEmail(v);
                      setFieldErrors((f) => ({ ...f, email: undefined }));
                    }}
                    placeholder="you@company.com"
                    autoComplete="username"
                    error={fieldErrors.email}
                  />
                  <div>
                    <div
                      onKeyUp={(e) => setCapsLock(e.getModifierState?.('CapsLock') ?? false)}
                      onKeyDown={(e) => setCapsLock(e.getModifierState?.('CapsLock') ?? false)}
                    >
                      <PasswordInput
                        inputRef={passwordRef}
                        label="Password"
                        labelAction={
                          <Link
                            href="/forgot-password"
                            className="rounded text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            Forgot password?
                          </Link>
                        }
                        value={password}
                        onChange={(v) => {
                          setPassword(v);
                          setFieldErrors((f) => ({ ...f, password: undefined }));
                        }}
                        autoComplete="current-password"
                        error={fieldErrors.password}
                      />
                    </div>
                    {capsLock && (
                      <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                        Caps Lock is on.
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
                      <input
                        type="checkbox"
                        checked={remember}
                        onChange={(e) => setRemember(e.target.checked)}
                        className="h-4 w-4 rounded border-border accent-primary"
                        aria-describedby="remember-hint"
                      />
                      Remember this device for 30 days
                    </label>
                    <p id="remember-hint" className="ml-6 mt-0.5 text-[11px] text-muted-foreground">
                      Skips the two-step code on this browser. Don’t tick this on a shared computer.
                    </p>
                  </div>

                  <div id="signin-status" aria-live="polite" className="space-y-2">
                    {notice && (
                      <p
                        role="status"
                        className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
                      >
                        {notice}
                      </p>
                    )}
                    {error && (
                      <p
                        role="alert"
                        className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                      >
                        {error}
                      </p>
                    )}
                    {needsVerification &&
                      (resent ? (
                        <p className="text-xs text-emerald-700 dark:text-emerald-300">
                          If that account needs verification, a new link has been sent.
                        </p>
                      ) : (
                        <button
                          type="button"
                          onClick={resend}
                          className="text-xs font-medium text-primary underline-offset-2 hover:underline"
                        >
                          Resend verification email
                        </button>
                      ))}
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    aria-busy={submitting}
                    className="group flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary text-sm font-semibold text-primary-foreground shadow-md transition-all hover:shadow-lg hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" /> Signing in…
                      </>
                    ) : (
                      <>
                        Sign in
                        <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                      </>
                    )}
                  </button>
                </form>

                {kind !== 'admin' && (
                  <p className="mt-8 text-center text-sm text-muted-foreground">
                    New to Techive Attendance?{' '}
                    <Link
                      href={registerHref}
                      className="font-semibold text-primary hover:underline"
                    >
                      Register your organization
                    </Link>
                  </p>
                )}
              </div>
            )}
          </main>

          <p className="text-center text-[11px] text-muted-foreground">
            Protected area. What you can do is set by your assigned role.
          </p>
        </div>

        {/* Product panel (large screens only — the form stays distraction-free on mobile). */}
        <aside className="relative hidden overflow-hidden bg-primary text-primary-foreground lg:flex lg:flex-col lg:justify-between lg:p-12">
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.12] [background-image:radial-gradient(currentColor_1px,transparent_1px)] [background-size:22px_22px]"
            aria-hidden
          />
          <div
            className="pointer-events-none absolute -right-32 -top-32 h-96 w-96 rounded-full bg-[radial-gradient(closest-side,hsl(var(--mk-amber)/0.35),transparent)]"
            aria-hidden
          />
          <p className="relative text-xs font-semibold uppercase tracking-[0.14em] text-primary-foreground/70">
            Techive Attendance
          </p>
          <div className="relative max-w-md">
            <p className="text-balance text-3xl font-semibold leading-tight tracking-tight">
              Punches from your terminals, delivered to your HR system: signed, retried,
              recoverable.
            </p>
            <ul className="mt-10 space-y-5">
              {[
                [
                  Layers,
                  'Your own workspace',
                  'Your organization’s data stays separate from every other organization’s.',
                ],
                [Signature, 'Signed delivery', 'HMAC-SHA256 or Ed25519 on every webhook.'],
                [
                  ShieldCheck,
                  'Two-step sign-in',
                  'Authenticator codes, with a policy your admins control.',
                ],
              ].map(([Icon, t, d]) => {
                const I = Icon as React.ComponentType<{ className?: string }>;
                return (
                  <li key={t as string} className="flex gap-3.5">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-foreground/12">
                      <I className="h-4 w-4" />
                    </span>
                    <span>
                      <span className="block text-sm font-semibold">{t as string}</span>
                      <span className="block text-sm text-primary-foreground/75">
                        {d as string}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
          <p className="relative text-xs text-primary-foreground/60">
            Need access? Ask your organization’s administrator to invite you.
          </p>
        </aside>
      </div>
    </PublicShell>
  );
}

/** TenantField with a forwarded input ref (for focusing the first invalid field). */
function TenantFieldWithRef({
  inputRef,
  ...props
}: React.ComponentProps<typeof TenantField> & {
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Point the ref at the rendered input.
    const el = wrap.current?.querySelector('input') ?? null;
    (inputRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
  });
  return (
    <div ref={wrap}>
      <TenantField {...props} />
    </div>
  );
}
