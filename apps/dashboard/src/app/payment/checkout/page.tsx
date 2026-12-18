'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Loader2, CreditCard, ShieldCheck } from 'lucide-react';
import { AuthShell } from '@/components/auth-shell';
import { Button } from '@/components/ui/button';

function CheckoutInner() {
  const router = useRouter();
  const txRef = useSearchParams().get('txRef') || '';
  const [info, setInfo] = useState<{
    amount: number;
    currency: string;
    provider: string;
    status: string;
    simulated: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!txRef) {
      setError('Missing payment reference.');
      return;
    }
    (async () => {
      try {
        const res = await fetch(`/api/payments/${txRef}/status`, { cache: 'no-store' });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(d?.error?.message || 'Payment not found.');
          return;
        }
        setInfo(d);
        if (d.status !== 'PENDING') router.replace(`/payment/callback?txRef=${txRef}`);
      } catch {
        setError('Could not reach the server.');
      }
    })();
  }, [txRef, router]);

  const confirm = async (outcome: 'success' | 'fail') => {
    setBusy(true);
    try {
      await fetch(`/api/payments/${txRef}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ outcome }),
      });
    } catch {
      /* ignore */
    }
    router.replace(`/payment/callback?txRef=${txRef}`);
  };

  return (
    <AuthShell title="Secure checkout" subtitle={info ? `${info.provider} · simulated` : undefined}>
      {error ? (
        <p className="text-sm text-red-500 text-center">{error}</p>
      ) : !info ? (
        <div className="flex justify-center py-6">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/20 p-4 text-center">
            <div className="text-xs text-muted-foreground">Amount due</div>
            <div className="text-2xl font-bold text-foreground">
              {info.currency} {info.amount}
            </div>
          </div>
          {info.simulated && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1 justify-center">
              <ShieldCheck className="h-3 w-3" /> Sandbox — no real charge. {info.provider}{' '}
              integration is pending.
            </p>
          )}
          <Button
            className="w-full font-semibold"
            disabled={busy}
            onClick={() => confirm('success')}
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
            ) : (
              <CreditCard className="h-4 w-4 mr-1.5" />
            )}
            Pay {info.currency} {info.amount} (simulate success)
          </Button>
          <button
            onClick={() => confirm('fail')}
            disabled={busy}
            className="w-full text-xs text-muted-foreground underline hover:text-foreground"
          >
            Simulate a failed payment
          </button>
        </div>
      )}
    </AuthShell>
  );
}

export default function PaymentCheckoutPage() {
  return (
    <Suspense fallback={<AuthShell title="Secure checkout">Loading…</AuthShell>}>
      <CheckoutInner />
    </Suspense>
  );
}
