'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Loader2, KeyRound, CheckCircle2 } from 'lucide-react';
import { AuthShell, AuthField } from '@/components/auth-shell';

export default function ActivatePage() {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/activation-codes/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message || data?.message || 'This code could not be redeemed.');
        return;
      }
      setDone(true);
    } catch {
      setError('Could not reach the server. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell
      title="Activate your workspace"
      subtitle="Enter the activation code from your administrator"
      footer={
        <Link href="/" className="underline">
          Back to dashboard
        </Link>
      }
    >
      {done ? (
        <div className="flex flex-col items-center gap-3 text-center">
          <CheckCircle2 className="h-10 w-10 text-emerald-500" />
          <p className="text-sm text-foreground">Your workspace is activated.</p>
          <Link
            href="/"
            className="h-9 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 inline-flex items-center"
          >
            Go to dashboard
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <AuthField
            label="Activation code"
            value={code}
            onChange={(v) => setCode(v.toUpperCase())}
            placeholder="XXXX-XXXX-XXXX"
            required
          />
          {error && <p className="text-xs text-red-500">{error}</p>}
          <button
            type="submit"
            disabled={submitting}
            className="w-full h-10 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 disabled:opacity-60 flex items-center justify-center gap-2"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <KeyRound className="h-4 w-4" />
            )}
            Activate
          </button>
        </form>
      )}
    </AuthShell>
  );
}
