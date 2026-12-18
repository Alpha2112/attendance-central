'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Loader2, CheckCircle2, XCircle } from 'lucide-react';
import { AuthShell } from '@/components/auth-shell';

function CallbackInner() {
  const txRef = useSearchParams().get('txRef') || '';
  const [status, setStatus] = useState<string>('PENDING');

  useEffect(() => {
    if (!txRef) {
      setStatus('UNKNOWN');
      return;
    }
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const res = await fetch(`/api/payments/${txRef}/status`, { cache: 'no-store' });
        const d = await res.json().catch(() => ({}));
        if (res.ok && d.status && d.status !== 'PENDING') {
          setStatus(d.status);
          return;
        }
      } catch {
        /* ignore */
      }
      if (tries++ < 10) timer = setTimeout(poll, 1200);
      else setStatus('PENDING');
    };
    void poll();
    return () => clearTimeout(timer);
  }, [txRef]);

  const ok = status === 'SUCCESS';
  const failed = status === 'FAILED' || status === 'CANCELED';

  return (
    <AuthShell
      title="Payment"
      footer={
        <Link href="/billing" className="underline">
          Back to billing
        </Link>
      }
    >
      <div className="flex flex-col items-center gap-3 text-center">
        {!ok && !failed && <Loader2 className="h-10 w-10 animate-spin text-primary" />}
        {ok && <CheckCircle2 className="h-10 w-10 text-emerald-500" />}
        {failed && <XCircle className="h-10 w-10 text-red-500" />}
        <p className="text-sm text-foreground">
          {ok
            ? 'Payment successful — your plan is active.'
            : failed
              ? 'Payment did not complete.'
              : 'Confirming your payment…'}
        </p>
        {ok && (
          <Link
            href="/"
            className="h-9 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 inline-flex items-center"
          >
            Go to dashboard
          </Link>
        )}
        {failed && (
          <Link href="/billing" className="text-xs underline text-muted-foreground">
            Try again
          </Link>
        )}
      </div>
    </AuthShell>
  );
}

export default function PaymentCallbackPage() {
  return (
    <Suspense fallback={<AuthShell title="Payment">Loading…</AuthShell>}>
      <CallbackInner />
    </Suspense>
  );
}
