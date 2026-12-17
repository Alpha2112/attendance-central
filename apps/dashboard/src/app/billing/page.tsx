'use client';

/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  CreditCard,
  RefreshCw,
  CheckCircle2,
  KeyRound,
  Receipt,
  X,
  ClipboardList,
  Loader2,
  Gauge,
  AlertTriangle,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/lib/auth';
import { paymentCountdown, formatAmount, type NextPayment } from '@/lib/next-payment';
import { planCardAction } from '@/lib/plan-card';

const REQ_TONE: Record<string, string> = {
  PENDING: 'bg-amber-500/10 text-amber-600 border-amber-500/30',
  UNDER_REVIEW: 'bg-indigo-500/10 text-indigo-600 border-indigo-500/30',
  MORE_INFO: 'bg-blue-500/10 text-blue-600 border-blue-500/30',
  INFO_SUBMITTED: 'bg-violet-500/10 text-violet-600 border-violet-500/30',
  APPROVED: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30',
  REJECTED: 'bg-danger-500/10 text-danger-600 border-danger-500/30',
  WITHDRAWN: 'bg-muted text-muted-foreground border-border',
};
const REQ_LABEL: Record<string, string> = {
  UNDER_REVIEW: 'UNDER REVIEW',
  MORE_INFO: 'NEEDS INFO',
  INFO_SUBMITTED: 'INFO SUBMITTED',
};
const reqStatusLabel = (s: string) => REQ_LABEL[s] ?? s;

const PAY_TONE: Record<string, string> = {
  SUCCESS: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30',
  PENDING: 'bg-amber-500/10 text-amber-600 border-amber-500/30',
  FAILED: 'bg-danger-500/10 text-danger-600 border-danger-500/30',
  CANCELED: 'bg-muted text-muted-foreground border-border',
};

/** A used/limit meter row; an unlimited (null) cap renders as ∞ with no bar. */
function UsageRow({
  label,
  used,
  max,
}: {
  label: string;
  used: number;
  max: number | null | undefined;
}) {
  const unlimited = max == null;
  const pct = unlimited || max === 0 ? 0 : Math.min(100, Math.round((used / max) * 100));
  const near = !unlimited && !!max && used / max >= 0.8;
  return (
    <div>
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium text-foreground">
          {used} / {unlimited ? '∞' : max}
        </span>
      </div>
      {!unlimited && (
        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full rounded-full ${near ? 'bg-amber-500' : 'bg-primary'}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * The next-payment block shown on the current-plan card. Shows the date + a live
 * countdown for a recurring plan, or a clear non-recurring message (free /
 * cancelled). Renders nothing for a grandfathered tenant with no subscription.
 */
function NextPaymentSummary({ np }: { np?: NextPayment | null }) {
  if (!np) return null;
  if (np.recurring && np.date) {
    const cd = paymentCountdown(np);
    const amt = formatAmount(np);
    const toneCls =
      cd.tone === 'overdue'
        ? 'text-danger-600'
        : cd.tone === 'due'
          ? 'text-amber-600'
          : 'text-foreground';
    return (
      <div className="shrink-0 text-right">
        <div className="text-[11px] text-muted-foreground">Next payment</div>
        <div className="text-sm font-semibold text-foreground">
          {new Date(np.date).toLocaleDateString()}
        </div>
        <div className={`text-[11px] font-medium ${toneCls}`}>
          {cd.label}
          {amt ? ` · ${amt}` : ''}
        </div>
      </div>
    );
  }
  const msg =
    np.reason === 'CANCELED'
      ? np.date
        ? `Cancelled — access until ${new Date(np.date).toLocaleDateString()}`
        : 'Cancelled — will not renew'
      : np.reason === 'FREE_PLAN'
        ? 'Free plan — no recurring payment'
        : null;
  if (!msg) return null;
  return (
    <div className="shrink-0 text-right">
      <div className="text-[11px] text-muted-foreground">Next payment</div>
      <div className="max-w-[12rem] text-xs font-medium text-muted-foreground">{msg}</div>
    </div>
  );
}

export default function BillingPage() {
  const [sub, setSub] = useState<any>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [providers, setProviders] = useState<any[]>([]);
  const [history, setHistory] = useState<any>({ payments: [], invoices: [] });
  const [activations, setActivations] = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [pay, setPay] = useState<{ plan: any; renew?: boolean } | null>(null);
  const [reqPlan, setReqPlan] = useState<any | null>(null);
  const [respondReq, setRespondReq] = useState<any | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { can } = useAuth();
  // Viewing is `billing.view`; changing the plan (pay, request, withdraw,
  // respond, redeem) is `billing.manage`. Controls stay visible but locked.
  const canManage = can('billing.manage');
  const LOCKED_TITLE = 'Requires the "Manage Billing" permission — ask a workspace admin.';

  const load = useCallback(async () => {
    try {
      const [s, p, pr, h, a, rq] = await Promise.all([
        fetch('/api/subscriptions/me', { cache: 'no-store' }),
        fetch('/api/plans', { cache: 'no-store' }),
        fetch('/api/payments/providers', { cache: 'no-store' }),
        fetch('/api/payments/me', { cache: 'no-store' }),
        fetch('/api/activation-codes/me', { cache: 'no-store' }),
        fetch('/api/plan-requests/me', { cache: 'no-store' }),
      ]);
      if (s.ok) setSub(await s.json());
      if (p.ok) setPlans(await p.json());
      if (pr.ok) setProviders(await pr.json());
      if (h.ok) setHistory(await h.json());
      if (a.ok) setActivations(await a.json());
      if (rq.ok) setRequests(await rq.json());
    } finally {
      setLoading(false);
    }
  }, []);
  const withdraw = useCallback(
    async (id: number) => {
      setActionError(null);
      try {
        const res = await fetch(`/api/plan-requests/${id}/withdraw`, { method: 'POST' });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          setActionError(d?.error?.message || d?.message || 'Could not withdraw the request.');
        }
      } catch {
        setActionError('Could not reach the server.');
      }
      void load();
    },
    [load],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const e = sub?.entitlements;
  // Same "open" set the server enforces (one in-flight request per workspace).
  const hasOpenRequest = requests.some((r) =>
    ['PENDING', 'UNDER_REVIEW', 'MORE_INFO', 'INFO_SUBMITTED'].includes(r.status),
  );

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
        {canManage ? (
          <Link
            href="/activate"
            className="text-xs underline text-muted-foreground hover:text-foreground flex items-center gap-1"
          >
            <KeyRound className="h-3.5 w-3.5" /> Have an activation code?
          </Link>
        ) : (
          <span
            title={LOCKED_TITLE}
            className="text-xs text-muted-foreground/60 flex items-center gap-1 cursor-not-allowed"
          >
            <KeyRound className="h-3.5 w-3.5" /> Have an activation code?
          </span>
        )}
      </div>

      {!canManage && (
        <div className="rounded-lg border border-border/60 bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground">
          You can view this workspace&apos;s plan and billing history. Changing the plan, paying or
          redeeming an activation code needs the <strong>Manage Billing</strong> permission — ask a
          workspace admin.
        </div>
      )}
      {actionError && (
        <div
          role="alert"
          className="rounded-lg border border-danger-500/40 bg-danger-500/10 px-4 py-2.5 text-xs text-danger-600"
        >
          {actionError}
        </div>
      )}

      {/* Current plan */}
      <Card className="border-border/60 bg-card/60">
        <CardHeader className="p-4 pb-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <CardTitle className="text-sm font-semibold">Current plan</CardTitle>
              <CardDescription className="text-xs">
                {e?.hasSubscription ? (
                  <>
                    <span className="font-medium text-foreground">{e.planName ?? e.planCode}</span>
                    {' · '}
                    {e.status}
                    {e.billingCycle
                      ? ` · ${e.billingCycle === 'ANNUAL' ? 'Annual' : 'Monthly'} billing`
                      : ''}
                  </>
                ) : (
                  'No active plan — you currently have unlimited access. Choose a plan below.'
                )}
              </CardDescription>
            </div>
            <NextPaymentSummary np={sub?.nextPayment} />
          </div>
        </CardHeader>
      </Card>

      {/* Usage & limits */}
      {sub?.usage && (
        <Card className="border-border/60 bg-card/60">
          <CardHeader className="p-4 pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
              <Gauge className="h-4 w-4" /> Usage &amp; limits
            </CardTitle>
            <CardDescription className="text-xs">
              Your current usage against this plan&rsquo;s limits.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-4 pt-2 space-y-3">
            <UsageRow label="Users" used={sub.usage.users} max={e?.maxUsers} />
            <UsageRow label="Devices" used={sub.usage.devices} max={e?.maxDevices} />
            <UsageRow
              label="Device models"
              used={sub.usage.deviceModels}
              max={e?.deviceModelLimit}
            />
            {Array.isArray(sub.warnings) && sub.warnings.length > 0 && (
              <div className="space-y-1 border-t border-border/40 pt-2">
                {sub.warnings.map((w: string, i: number) => (
                  <p key={i} className="flex items-center gap-1 text-[11px] text-amber-600">
                    <AlertTriangle className="h-3 w-3 shrink-0" /> {w}
                  </p>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Plan picker */}
      <div className="grid md:grid-cols-3 gap-4">
        {plans.map((p) => {
          const { current, locked, renewable, label, showRequestLink } = planCardAction(p, e);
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
                  variant={locked ? 'outline' : 'default'}
                  disabled={locked || !canManage}
                  title={!locked && !canManage ? LOCKED_TITLE : undefined}
                  onClick={() => setPay({ plan: p, renew: renewable })}
                >
                  {label}
                </Button>
                {showRequestLink && (
                  <button
                    type="button"
                    disabled={hasOpenRequest || !canManage}
                    title={!canManage ? LOCKED_TITLE : undefined}
                    onClick={() => setReqPlan(p)}
                    className="w-full text-[11px] text-muted-foreground underline hover:text-foreground disabled:no-underline disabled:opacity-50"
                  >
                    {hasOpenRequest ? 'Request pending…' : 'Request approval instead'}
                  </button>
                )}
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

      {/* Payment history (simulated) */}
      <Card className="border-border/60 bg-card/60">
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
            <CreditCard className="h-4 w-4" /> Payment history
          </CardTitle>
          <CardDescription className="text-xs">
            Checkout attempts and their outcome. Payments are simulated (sandbox) until a live
            gateway is configured.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {history.payments.length === 0 ? (
            <p className="p-6 text-center text-xs text-muted-foreground">No payments yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="border-b border-border/60 text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="p-3 text-left">Reference</th>
                  <th className="p-3 text-left">Method</th>
                  <th className="p-3 text-left">Amount</th>
                  <th className="p-3 text-left">Status</th>
                  <th className="p-3 text-left">Date</th>
                </tr>
              </thead>
              <tbody>
                {history.payments.map((p: any, i: number) => (
                  <tr key={i} className="border-b border-border/40">
                    <td className="p-3 font-mono text-[11px]">{p.tx_ref}</td>
                    <td className="p-3 text-xs">
                      {p.provider}
                      {Number(p.simulated) === 1 && (
                        <span className="ml-1.5 text-[10px] text-amber-600">sandbox</span>
                      )}
                    </td>
                    <td className="p-3 text-xs">
                      {p.currency} {p.amount}
                    </td>
                    <td className="p-3">
                      <Badge
                        variant="outline"
                        className={`text-[10px] ${PAY_TONE[p.status] ?? 'bg-muted text-muted-foreground border-border'}`}
                      >
                        {p.status}
                      </Badge>
                    </td>
                    <td className="p-3 text-[11px] text-muted-foreground">
                      {p.created_at ? new Date(p.created_at).toLocaleDateString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {/* Activation history */}
      <Card className="border-border/60 bg-card/60">
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
            <KeyRound className="h-4 w-4" /> Activation history
          </CardTitle>
          <CardDescription className="text-xs">
            Activation codes issued for your workspace and their status.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {activations.length === 0 ? (
            <p className="p-6 text-center text-xs text-muted-foreground">
              No activation codes yet.
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead className="border-b border-border/60 text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="p-3 text-left">Code</th>
                  <th className="p-3 text-left">Plan</th>
                  <th className="p-3 text-left">Status</th>
                  <th className="p-3 text-left">Issued</th>
                  <th className="p-3 text-left">Redeemed</th>
                  <th className="p-3 text-left">Expires</th>
                </tr>
              </thead>
              <tbody>
                {activations.map((ac: any) => {
                  const tone =
                    ac.status === 'REDEEMED'
                      ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30'
                      : ac.status === 'ACTIVE'
                        ? 'bg-blue-500/10 text-blue-600 border-blue-500/30'
                        : ac.status === 'REVOKED'
                          ? 'bg-danger-500/10 text-danger-600 border-danger-500/30'
                          : 'bg-muted text-muted-foreground border-border';
                  return (
                    <tr key={ac.id} className="border-b border-border/40">
                      <td className="p-3 font-mono text-[11px]">{ac.code_prefix}-····-····</td>
                      <td className="p-3 text-xs">{ac.plan_code ?? '—'}</td>
                      <td className="p-3">
                        <Badge variant="outline" className={`text-[10px] ${tone}`}>
                          {ac.status}
                        </Badge>
                      </td>
                      <td className="p-3 text-[11px] text-muted-foreground">
                        {ac.created_at ? new Date(ac.created_at).toLocaleDateString() : '—'}
                      </td>
                      <td className="p-3 text-[11px] text-muted-foreground">
                        {ac.redeemed_at ? new Date(ac.redeemed_at).toLocaleDateString() : '—'}
                      </td>
                      <td className="p-3 text-[11px] text-muted-foreground">
                        {ac.expires_at ? new Date(ac.expires_at).toLocaleDateString() : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {/* My plan requests */}
      <Card className="border-border/60 bg-card/60">
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
            <ClipboardList className="h-4 w-4" /> My plan requests
          </CardTitle>
          <CardDescription className="text-xs">
            Plan-change requests submitted for platform-admin approval. A request does not change
            your plan until it is approved.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {requests.length === 0 ? (
            <p className="p-6 text-center text-xs text-muted-foreground">No plan requests yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="border-b border-border/60 text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="p-3 text-left">Requested plan</th>
                  <th className="p-3 text-left">Type</th>
                  <th className="p-3 text-left">Status</th>
                  <th className="p-3 text-left">Submitted</th>
                  <th className="p-3 text-left">Admin note</th>
                  <th className="p-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((r: any) => {
                  const open = ['PENDING', 'UNDER_REVIEW', 'MORE_INFO', 'INFO_SUBMITTED'].includes(
                    r.status,
                  );
                  const needsInfo = r.status === 'MORE_INFO';
                  const tone = REQ_TONE[r.status] ?? 'bg-muted text-muted-foreground border-border';
                  return (
                    <tr key={r.id} className="border-b border-border/40 align-top">
                      <td className="p-3 text-xs font-medium">{r.requested_plan ?? '—'}</td>
                      <td className="p-3 text-[11px] text-muted-foreground">{r.kind}</td>
                      <td className="p-3">
                        <Badge variant="outline" className={`text-[10px] ${tone}`}>
                          {reqStatusLabel(r.status)}
                        </Badge>
                      </td>
                      <td className="p-3 text-[11px] text-muted-foreground">
                        {r.created_at ? new Date(r.created_at).toLocaleDateString() : '—'}
                      </td>
                      <td className="p-3 text-[11px] text-muted-foreground max-w-[240px]">
                        {r.decision_comment || '—'}
                      </td>
                      <td className="p-3 text-right">
                        <div className="flex flex-col items-end gap-1">
                          {needsInfo && (
                            <button
                              type="button"
                              disabled={!canManage}
                              title={!canManage ? LOCKED_TITLE : undefined}
                              onClick={() => setRespondReq(r)}
                              className="text-[11px] font-semibold text-primary hover:underline disabled:opacity-50 disabled:no-underline disabled:cursor-not-allowed"
                            >
                              Respond
                            </button>
                          )}
                          {open ? (
                            <button
                              type="button"
                              disabled={!canManage}
                              title={!canManage ? LOCKED_TITLE : undefined}
                              onClick={() => void withdraw(r.id)}
                              className="text-[11px] text-danger-600 hover:underline disabled:opacity-50 disabled:no-underline disabled:cursor-not-allowed"
                            >
                              Withdraw
                            </button>
                          ) : (
                            !needsInfo && (
                              <span className="text-[11px] text-muted-foreground">—</span>
                            )
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {pay && (
        <PayDrawer
          plan={pay.plan}
          renew={pay.renew}
          providers={providers}
          onClose={() => setPay(null)}
        />
      )}
      {reqPlan && (
        <RequestPlanModal
          plan={reqPlan}
          onClose={() => setReqPlan(null)}
          onDone={() => {
            setReqPlan(null);
            void load();
          }}
        />
      )}
      {respondReq && (
        <RespondDrawer
          req={respondReq}
          onClose={() => setRespondReq(null)}
          onDone={() => {
            setRespondReq(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

function PayDrawer({
  plan,
  renew = false,
  providers,
  onClose,
}: {
  plan: any;
  /** Paying again for the expired current plan. */
  renew?: boolean;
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
          <h2 className="text-sm font-bold text-foreground">
            {renew ? `Renew ${plan.name}` : `Subscribe to ${plan.name}`}
          </h2>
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

function RequestPlanModal({
  plan,
  onClose,
  onDone,
}: {
  plan: any;
  onClose: () => void;
  onDone: () => void;
}) {
  const [cycle, setCycle] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/plan-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planId: plan.id, billingCycle: cycle, reason }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d?.error?.message || d?.message || 'Could not submit request');
        setBusy(false);
        return;
      }
      onDone();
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
        className="relative flex h-full w-full max-w-md flex-col border-l border-border bg-card shadow-2xl animate-in slide-in-from-right-[100%] duration-300"
      >
        <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 p-4">
          <h2 className="text-sm font-bold text-foreground">
            Request &ldquo;{plan.name}&rdquo; plan
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          <p className="text-xs text-muted-foreground">
            This sends a request to the platform administrators. Your current plan does not change
            until the request is approved.
          </p>
          <div>
            <label className="mb-1 block text-xs font-semibold">Billing cycle</label>
            <select
              value={cycle}
              onChange={(ev) => setCycle(ev.target.value as any)}
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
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
            <label className="mb-1 block text-xs font-semibold">Reason (optional)</label>
            <textarea
              value={reason}
              onChange={(ev) => setReason(ev.target.value)}
              rows={3}
              maxLength={1000}
              placeholder="Why do you need this plan?"
              className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-border/60 bg-muted/20 p-3">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button size="sm" className="font-semibold" disabled={busy} onClick={submit}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Submit request'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function RespondDrawer({
  req,
  onClose,
  onDone,
}: {
  req: any;
  onClose: () => void;
  onDone: () => void;
}) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!message.trim()) {
      setError('Enter the requested information.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/plan-requests/${req.id}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d?.error?.message || d?.message || 'Could not submit your response');
        setBusy(false);
        return;
      }
      onDone();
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
        className="relative flex h-full w-full max-w-md flex-col border-l border-border bg-card shadow-2xl animate-in slide-in-from-right-[100%] duration-300"
      >
        <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 p-4">
          <h2 className="text-sm font-bold text-foreground">Provide requested information</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              Your request
            </div>
            <div className="mt-0.5 text-sm font-medium text-foreground">
              {req.requested_plan} · {req.kind}
            </div>
          </div>
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              What the administrator asked for
            </div>
            <p className="mt-0.5 rounded-md border border-blue-500/20 bg-blue-500/5 p-2 text-xs text-foreground">
              {req.decision_comment || 'Please provide more detail about your request.'}
            </p>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Your response</label>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={4}
              maxLength={1000}
              placeholder="Provide the requested information…"
              className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-border/60 bg-muted/20 p-3">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            size="sm"
            className="font-semibold"
            disabled={busy || !message.trim()}
            onClick={submit}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Submit information'}
          </Button>
        </div>
      </div>
    </div>
  );
}
