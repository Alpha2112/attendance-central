'use client';

/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { CreditCard, RefreshCw, CheckCircle2, KeyRound, Receipt, X } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

export default function BillingPage() {
  const [sub, setSub] = useState<any>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [providers, setProviders] = useState<any[]>([]);
  const [history, setHistory] = useState<any>({ payments: [], invoices: [] });
  const [loading, setLoading] = useState(true);
  const [pay, setPay] = useState<{ plan: any } | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, p, pr, h] = await Promise.all([
        fetch('/api/subscriptions/me', { cache: 'no-store' }),
        fetch('/api/plans', { cache: 'no-store' }),
        fetch('/api/payments/providers', { cache: 'no-store' }),
        fetch('/api/payments/me', { cache: 'no-store' }),
      ]);
      if (s.ok) setSub(await s.json());
      if (p.ok) setPlans(await p.json());
      if (pr.ok) setProviders(await pr.json());
      if (h.ok) setHistory(await h.json());
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const e = sub?.entitlements;

  if (loading) {
    return (
      <div className="p-10 text-center text-xs text-muted-foreground flex flex-col items-center gap-2">
        <RefreshCw className="h-5 w-5 animate-spin text-primary" /> Loading billing…
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-12">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <CreditCard className="h-5 w-5 text-primary" /> Billing &amp; Plans
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Manage your subscription, pay, and view invoices.
          </p>
        </div>
        <Link
          href="/activate"
          className="text-xs underline text-muted-foreground hover:text-foreground flex items-center gap-1"
        >
          <KeyRound className="h-3.5 w-3.5" /> Have an activation code?
        </Link>
      </div>

      {/* Current plan */}
      <Card className="border-border/60 bg-card/60">
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm font-semibold">Current plan</CardTitle>
          <CardDescription className="text-xs">
            {e?.hasSubscription
              ? `${e.planName ?? e.planCode} · ${e.status}${e.currentPeriodEnd ? ` · renews ${new Date(e.currentPeriodEnd).toLocaleDateString()}` : ''}`
              : 'No active plan — you currently have unlimited access. Choose a plan below.'}
          </CardDescription>
        </CardHeader>
      </Card>

      {/* Plan picker */}
      <div className="grid md:grid-cols-3 gap-4">
        {plans.map((p) => {
          const current = e?.planCode === p.code;
          return (
            <Card
              key={p.id}
              className={`border-border/60 bg-card/60 ${current ? 'ring-1 ring-primary/50' : ''}`}
            >
              <CardHeader className="p-4 pb-2">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base font-bold">{p.name}</CardTitle>
                  {current && (
                    <Badge
                      variant="outline"
                      className="text-[10px] bg-emerald-500/10 text-emerald-600 border-emerald-500/30"
                    >
                      Current
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="p-4 pt-2 space-y-3">
                <div>
                  <span className="text-xl font-bold">
                    {p.currency} {p.priceMonthly}
                  </span>
                  <span className="text-xs text-muted-foreground"> /mo</span>
                </div>
                <ul className="text-[11px] text-muted-foreground space-y-0.5">
                  <li>
                    {p.maxUsers ?? '∞'} users · {p.maxDevices ?? '∞'} devices
                  </li>
                  <li>{p.deviceModelLimit ?? '∞'} device models</li>
                  <li>
                    {Object.entries(p.features)
                      .filter(([, on]) => on)
                      .map(([k]) => k.replace(/_/g, ' '))
                      .join(', ') || 'core features'}
                  </li>
                </ul>
                <Button
                  size="sm"
                  className="w-full font-semibold"
                  variant={current ? 'outline' : 'default'}
                  disabled={current}
                  onClick={() => setPay({ plan: p })}
                >
                  {current ? 'Current plan' : Number(p.priceMonthly) === 0 ? 'Choose' : 'Subscribe'}
                </Button>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Billing history */}
      <Card className="border-border/60 bg-card/60">
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
            <Receipt className="h-4 w-4" /> Invoices
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {history.invoices.length === 0 ? (
            <p className="p-6 text-center text-xs text-muted-foreground">No invoices yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="border-b border-border/60 text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="p-3 text-left">Invoice</th>
                  <th className="p-3 text-left">Plan</th>
                  <th className="p-3 text-left">Amount</th>
                  <th className="p-3 text-left">Status</th>
                  <th className="p-3 text-left">Paid</th>
                </tr>
              </thead>
              <tbody>
                {history.invoices.map((inv: any, i: number) => (
                  <tr key={i} className="border-b border-border/40">
                    <td className="p-3 font-mono text-[11px]">{inv.number}</td>
                    <td className="p-3 text-xs">{inv.plan_code ?? '—'}</td>
                    <td className="p-3 text-xs">
                      {inv.currency} {inv.amount}
                    </td>
                    <td className="p-3">
                      <Badge
                        variant="outline"
                        className="text-[10px] bg-emerald-500/10 text-emerald-600 border-emerald-500/30"
                      >
                        {inv.status}
                      </Badge>
                    </td>
                    <td className="p-3 text-[11px] text-muted-foreground">
                      {inv.paid_at ? new Date(inv.paid_at).toLocaleDateString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {pay && <PayDrawer plan={pay.plan} providers={providers} onClose={() => setPay(null)} />}
    </div>
  );
}

function PayDrawer({
  plan,
  providers,
  onClose,
}: {
  plan: any;
  providers: any[];
  onClose: () => void;
}) {
  const [cycle, setCycle] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [provider, setProvider] = useState<string>(providers[0]?.code ?? 'CHAPA');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amount = cycle === 'ANNUAL' ? plan.priceAnnual : plan.priceMonthly;

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/payments/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planId: plan.id, billingCycle: cycle, provider }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d?.error?.message || d?.message || 'Could not start checkout');
        setBusy(false);
        return;
      }
      window.location.href = d.checkoutUrl; // redirect to (simulated) gateway
    } catch {
      setError('Could not reach the server');
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden
      />
      <div
        role="dialog"
        aria-modal="true"
        className="relative h-full w-full max-w-md bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right-[100%] duration-300"
      >
        <div className="p-4 border-b border-border/60 flex items-center justify-between bg-muted/20">
          <h2 className="text-sm font-bold text-foreground">Subscribe to {plan.name}</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4 space-y-3 flex-1">
          <div>
            <label className="text-xs font-semibold mb-1 block">Billing cycle</label>
            <select
              value={cycle}
              onChange={(e) => setCycle(e.target.value as any)}
              className="w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
            >
              <option value="MONTHLY">
                Monthly — {plan.currency} {plan.priceMonthly}
              </option>
              <option value="ANNUAL">
                Annual — {plan.currency} {plan.priceAnnual}
              </option>
            </select>
          </div>
          <div>
            <label className="text-xs font-semibold mb-1 block">Payment method</label>
            <div className="space-y-1.5">
              {providers.map((pr) => (
                <label
                  key={pr.code}
                  className="flex items-center gap-2 text-sm border border-border rounded-md px-3 py-2 cursor-pointer hover:bg-muted/40"
                >
                  <input
                    type="radio"
                    name="provider"
                    checked={provider === pr.code}
                    onChange={() => setProvider(pr.code)}
                  />
                  <span className="flex-1">{pr.label}</span>
                  {pr.simulated && <span className="text-[10px] text-amber-600">sandbox</span>}
                </label>
              ))}
            </div>
          </div>
          <div className="rounded-lg border border-border bg-muted/20 p-3 text-center">
            <div className="text-xs text-muted-foreground">Total</div>
            <div className="text-xl font-bold text-foreground">
              {plan.currency} {amount}
            </div>
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
        </div>
        <div className="border-t border-border/60 bg-muted/20 p-3 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button size="sm" className="font-semibold" disabled={busy} onClick={start}>
            {busy ? (
              'Starting…'
            ) : (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" /> Continue to payment
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
