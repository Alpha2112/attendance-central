'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Loader2, Send, MailCheck } from 'lucide-react';
import { AuthShell, AuthField } from '@/components/auth-shell';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await fetch('/api/onboarding/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      // Always show the same generic confirmation (no account enumeration).
      setDone(true);
    } catch {
      setDone(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell
      title="Reset your password"
      subtitle="We'll email you a reset link"
      footer={
        <Link href="/login" className="underline">
          Back to sign in
        </Link>
      }
    >
      {done ? (
        <div className="flex flex-col items-center gap-3 text-center">
          <MailCheck className="h-10 w-10 text-emerald-500" />
          <p className="text-sm text-foreground">
            If that email is registered, a reset link is on its way.
          </p>
          <p className="text-xs text-muted-foreground">The link expires in 1 hour.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <AuthField
            label="Email"
            type="email"
            value={email}
            onChange={setEmail}
            placeholder="you@company.com"
            autoComplete="username"
            required
          />
          <button
            type="submit"
            disabled={submitting}
            className="w-full h-10 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 disabled:opacity-60 flex items-center justify-center gap-2"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            Send reset link
          </button>
        </form>
      )}
    </AuthShell>
  );
}
