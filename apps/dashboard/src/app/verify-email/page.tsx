'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Loader2, CheckCircle2, XCircle } from 'lucide-react';
import { AuthShell } from '@/components/auth-shell';

function VerifyInner() {
  const params = useSearchParams();
  const token = params.get('token') || '';
  const [state, setState] = useState<'working' | 'ok' | 'error'>('working');
  const [message, setMessage] = useState('Verifying your email…');
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return; // guard against double-invoke in dev strict mode
    ran.current = true;
    if (!token) {
      setState('error');
      setMessage('This verification link is missing its token.');
      return;
    }
    (async () => {
      try {
        const res = await fetch('/api/onboarding/verify-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          setState('ok');
          setMessage(data?.message || 'Email verified. You can now sign in.');
        } else {
          setState('error');
          setMessage(
            data?.error?.message || data?.message || 'This link is invalid or has expired.',
          );
        }
      } catch {
        setState('error');
        setMessage('Could not reach the server. Please try again.');
      }
    })();
  }, [token]);

  return (
    <AuthShell
      title="Email verification"
      footer={
        <Link href="/login" className="underline">
          Go to sign in
        </Link>
      }
    >
      <div className="flex flex-col items-center gap-3 text-center">
        {state === 'working' && <Loader2 className="h-10 w-10 animate-spin text-primary" />}
        {state === 'ok' && <CheckCircle2 className="h-10 w-10 text-emerald-500" />}
        {state === 'error' && <XCircle className="h-10 w-10 text-red-500" />}
        <p className="text-sm text-foreground">{message}</p>
        {state === 'error' && (
          <Link href="/login" className="text-xs underline text-muted-foreground">
            You can request a new link from the sign-in page.
          </Link>
        )}
      </div>
    </AuthShell>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<AuthShell title="Email verification">Loading…</AuthShell>}>
      <VerifyInner />
    </Suspense>
  );
}
