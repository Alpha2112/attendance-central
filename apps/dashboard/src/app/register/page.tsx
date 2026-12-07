'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2, UserPlus, MailCheck, Check, X } from 'lucide-react';
import { AuthShell, AuthField } from '@/components/auth-shell';
import { rootDomainOf } from '@/lib/host';

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
}

type CheckState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'ok'; normalized: string }
  | { status: 'bad'; reason: string };

export default function RegisterPage() {
  const [organizationName, setOrg] = useState('');
  const [adminFullName, setName] = useState('');
  const [adminEmail, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [subdomain, setSubdomain] = useState('');
  const [subTouched, setSubTouched] = useState(false);
  const [check, setCheck] = useState<CheckState>({ status: 'idle' });
  const [rootDomain, setRootDomain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  // Resolve the root domain for the live URL preview (e.g. lvh.me / yoursaas.com).
  useEffect(() => {
    setRootDomain(rootDomainOf(window.location.host));
  }, []);

  // Suggest a subdomain from the organization name until the user edits it.
  useEffect(() => {
    if (!subTouched) setSubdomain(slugify(organizationName));
  }, [organizationName, subTouched]);

  // Debounced availability check.
  useEffect(() => {
    const value = subdomain.trim();
    if (!value) {
      setCheck({ status: 'idle' });
      return;
    }
    setCheck({ status: 'checking' });
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/public/subdomain-check?value=${encodeURIComponent(value)}`, {
          cache: 'no-store',
        });
        const d = (await res.json()) as {
          available: boolean;
          normalized: string | null;
          reason?: string;
        };
        if (d.available && d.normalized) setCheck({ status: 'ok', normalized: d.normalized });
        else
          setCheck({ status: 'bad', reason: d.reason || 'That workspace address is unavailable.' });
      } catch {
        setCheck({ status: 'idle' });
      }
    }, 400);
    return () => clearTimeout(t);
  }, [subdomain]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/onboarding/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationName,
          adminFullName,
          adminEmail,
          password,
          subdomain: subdomain.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message || data?.message || 'Registration failed.');
        return;
      }
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  };

  if (done) {
    return (
      <AuthShell
        title="Check your email"
        subtitle="One more step to activate your workspace"
        footer={
          <>
            Already verified?{' '}
            <Link href="/login" className="underline">
              Sign in
            </Link>
          </>
        }
      >
        <div className="flex flex-col items-center gap-3 text-center">
          <MailCheck className="h-10 w-10 text-emerald-500" />
          <p className="text-sm text-foreground">
            We sent a verification link to <span className="font-semibold">{adminEmail}</span>.
          </p>
          <p className="text-xs text-muted-foreground">
            Click it to verify your email and activate your workspace at{' '}
            <span className="font-mono text-foreground">
              {(check.status === 'ok' ? check.normalized : subdomain) || 'your-workspace'}.
              {rootDomain}
            </span>
            . The link expires in 24 hours.
          </p>
        </div>
      </AuthShell>
    );
  }

  const subDisabledSubmit = subdomain.trim().length > 0 && check.status !== 'ok';

  return (
    <AuthShell
      title="Create your workspace"
      subtitle="Register your organization on Techive"
      footer={
        <>
          Already have an account?{' '}
          <Link href="/login" className="underline">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-3">
        <AuthField
          label="Organization name"
          value={organizationName}
          onChange={setOrg}
          placeholder="Acme Inc."
          required
        />

        {/* Workspace address (subdomain) */}
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">Workspace address</label>
          <div className="flex items-center rounded-lg border border-border bg-background focus-within:ring-2 focus-within:ring-ring">
            <input
              value={subdomain}
              onChange={(e) => {
                setSubTouched(true);
                setSubdomain(e.target.value.toLowerCase());
              }}
              placeholder="acme"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              className="h-10 min-w-0 flex-1 rounded-l-lg bg-transparent px-3 text-sm outline-none"
            />
            <span className="shrink-0 px-3 text-xs text-muted-foreground">
              .{rootDomain || '…'}
            </span>
          </div>
          <div className="flex min-h-[16px] items-center gap-1 text-[11px]">
            {check.status === 'checking' && (
              <span className="text-muted-foreground">Checking availability…</span>
            )}
            {check.status === 'ok' && (
              <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                <Check className="h-3 w-3" /> {check.normalized}.{rootDomain} is available
              </span>
            )}
            {check.status === 'bad' && (
              <span className="flex items-center gap-1 text-rose-600 dark:text-rose-400">
                <X className="h-3 w-3" /> {check.reason}
              </span>
            )}
            {check.status === 'idle' && (
              <span className="text-muted-foreground">
                Leave blank to auto-generate from your name.
              </span>
            )}
          </div>
        </div>

        <AuthField
          label="Your name"
          value={adminFullName}
          onChange={setName}
          placeholder="Jane Doe"
          required
        />
        <AuthField
          label="Work email"
          type="email"
          value={adminEmail}
          onChange={setEmail}
          placeholder="you@company.com"
          autoComplete="username"
          required
        />
        <AuthField
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          placeholder="At least 8 characters"
          autoComplete="new-password"
          required
        />
        {error && <p className="text-xs text-red-500">{error}</p>}
        <button
          type="submit"
          disabled={submitting || subDisabledSubmit}
          className="w-full h-10 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 disabled:opacity-60 flex items-center justify-center gap-2"
        >
          {submitting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <UserPlus className="h-4 w-4" />
          )}
          Create workspace
        </button>
      </form>
    </AuthShell>
  );
}
