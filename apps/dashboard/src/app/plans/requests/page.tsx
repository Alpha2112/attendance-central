'use client';

/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useCallback, useEffect, useState } from 'react';
import { ClipboardCheck, RefreshCw, Search, X, Loader2, ArrowRight } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/lib/auth';

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'ALL' },
  { value: 'PENDING', label: 'PENDING' },
  { value: 'UNDER_REVIEW', label: 'REVIEWING' },
  { value: 'MORE_INFO', label: 'NEEDS INFO' },
  { value: 'INFO_SUBMITTED', label: 'SUBMITTED' },
  { value: 'APPROVED', label: 'APPROVED' },
  { value: 'REJECTED', label: 'REJECTED' },
  { value: 'WITHDRAWN', label: 'WITHDRAWN' },
];

const STATUS_TONE: Record<string, string> = {
  PENDING: 'bg-amber-500/10 text-amber-600 border-amber-500/30',
  UNDER_REVIEW: 'bg-indigo-500/10 text-indigo-600 border-indigo-500/30',
  MORE_INFO: 'bg-blue-500/10 text-blue-600 border-blue-500/30',
  INFO_SUBMITTED: 'bg-violet-500/10 text-violet-600 border-violet-500/30',
  APPROVED: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30',
  REJECTED: 'bg-danger-500/10 text-danger-600 border-danger-500/30',
  WITHDRAWN: 'bg-muted text-muted-foreground border-border',
  CANCELLED: 'bg-muted text-muted-foreground border-border',
};
const STATUS_LABEL: Record<string, string> = {
  UNDER_REVIEW: 'UNDER REVIEW',
  MORE_INFO: 'NEEDS INFO',
  INFO_SUBMITTED: 'INFO SUBMITTED',
};
const statusLabel = (s: string) => STATUS_LABEL[s] ?? s;

export default function PlanRequestsPage() {
  const { can } = useAuth();
  const [items, setItems] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState(''); // default: ALL
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<any | null>(null); // request open in the review drawer

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (search.trim()) params.set('search', search.trim());
      const res = await fetch(`/api/plan-requests?${params.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        const d = await res.json();
        setItems(d.items ?? []);
        setTotal(d.total ?? 0);
      }
    } finally {
      setLoading(false);
    }
  }, [status, search]);

  useEffect(() => {
    const t = setTimeout(() => void load(), search ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  if (!can('subscriptions.manage')) {
    return (
      <div className="mx-auto mt-24 max-w-md text-center text-sm text-muted-foreground">
        You don&rsquo;t have permission to review plan requests.
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-6xl mx-auto pb-12">
      <div className="flex items-center justify-between gap-3 border-b border-border pb-4">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <ClipboardCheck className="h-5 w-5 text-primary" /> Plan Requests
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Review and decide tenant plan-change requests across the platform.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </Button>
      </div>

      {/* Search & Filter Bar */}
      <div className="flex flex-col items-center justify-between gap-3 md:flex-row">
        <div className="relative w-full flex-1 md:max-w-md">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search by tenant name, code, or subdomain..."
            className="border-border/60 bg-card/60 pl-9 text-sm"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 md:w-auto">
          <div className="flex flex-wrap items-center rounded-lg border border-border/60 bg-card/40 p-1 text-xs">
            <span className="px-2 font-semibold text-muted-foreground">Status:</span>
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.value || 'all'}
                onClick={() => setStatus(f.value)}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  status === f.value
                    ? 'bg-primary font-semibold text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <Card className="border-border/60 bg-card/60">
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm font-semibold">Requests</CardTitle>
          <CardDescription className="text-xs">{total} total</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {loading && items.length === 0 ? (
            <p className="p-8 text-center text-xs text-muted-foreground">Loading…</p>
          ) : items.length === 0 ? (
            <p className="p-8 text-center text-xs text-muted-foreground">
              No requests match these filters.
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead className="border-b border-border/60 text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="p-3 text-left">Tenant</th>
                  <th className="p-3 text-left">Change</th>
                  <th className="p-3 text-left">Status</th>
                  <th className="p-3 text-left">Submitted</th>
                  <th className="p-3 text-right">Review</th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => setActive(r)}
                    className="cursor-pointer border-b border-border/40 hover:bg-muted/40"
                  >
                    <td className="p-3">
                      <div className="text-xs font-semibold text-foreground">{r.tenant_name}</div>
                      <div className="text-[10px] font-mono text-muted-foreground">
                        {r.tenant_subdomain ?? `#${r.tenant_id}`}
                      </div>
                    </td>
                    <td className="p-3 text-xs">
                      <span className="text-muted-foreground">{r.current_plan ?? 'none'}</span>
                      <span className="text-muted-foreground"> → </span>
                      <span className="font-semibold text-foreground">{r.requested_plan}</span>
                      <div className="text-[10px] text-muted-foreground">
                        {r.kind} · {r.billing_cycle}
                      </div>
                    </td>
                    <td className="p-3">
                      <Badge
                        variant="outline"
                        className={`text-[10px] ${STATUS_TONE[r.status] ?? ''}`}
                      >
                        {statusLabel(r.status)}
                      </Badge>
                    </td>
                    <td className="p-3 text-[11px] text-muted-foreground">
                      {r.created_at ? new Date(r.created_at).toLocaleDateString() : '—'}
                    </td>
                    <td className="p-3 text-right">
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
                        Review <ArrowRight className="h-3 w-3" />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {active && (
        <ReviewDrawer
          req={active}
          onClose={() => setActive(null)}
          onDone={() => {
            setActive(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="mt-0.5 text-sm text-foreground">{children}</div>
    </div>
  );
}

function ReviewDrawer({
  req,
  onClose,
  onDone,
}: {
  req: any;
  onClose: () => void;
  onDone: () => void;
}) {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = ['PENDING', 'UNDER_REVIEW', 'MORE_INFO', 'INFO_SUBMITTED'].includes(req.status);
  const canStartReview = req.status === 'PENDING' || req.status === 'INFO_SUBMITTED';

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const act = async (action: 'approve' | 'reject' | 'request-info' | 'start-review') => {
    if ((action === 'reject' || action === 'request-info') && !comment.trim()) {
      setError('A comment is required for this action.');
      return;
    }
    setBusy(action);
    setError(null);
    try {
      const res = await fetch(`/api/plan-requests/${req.id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ comment }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d?.error?.message || d?.message || 'Could not complete this action');
        setBusy(null);
        return;
      }
      onDone();
    } catch {
      setError('Could not reach the server');
      setBusy(null);
    }
  };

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
          <div>
            <h2 className="text-sm font-bold text-foreground">Review request</h2>
            <p className="text-[11px] text-muted-foreground">{req.tenant_name}</p>
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <div className="flex items-center justify-between">
            <Field label="Status">
              <Badge variant="outline" className={`text-[10px] ${STATUS_TONE[req.status] ?? ''}`}>
                {statusLabel(req.status)}
              </Badge>
            </Field>
            <Field label="Submitted">
              <span className="text-xs text-muted-foreground">
                {req.created_at ? new Date(req.created_at).toLocaleString() : '—'}
              </span>
            </Field>
          </div>

          <Field label="Change">
            <span className="text-muted-foreground">{req.current_plan ?? 'none'}</span>
            <span className="text-muted-foreground"> → </span>
            <span className="font-semibold">{req.requested_plan}</span>
            <span className="ml-2 text-[11px] text-muted-foreground">
              ({req.kind} · {req.billing_cycle})
            </span>
          </Field>

          <Field label="Tenant">
            <span className="text-xs">
              {req.tenant_name}{' '}
              <span className="font-mono text-muted-foreground">
                ({req.tenant_subdomain ?? `#${req.tenant_id}`})
              </span>
            </span>
            {req.requested_by_name && (
              <div className="text-[11px] text-muted-foreground">by {req.requested_by_name}</div>
            )}
          </Field>

          <Field label="Reason from tenant">
            <p className="text-xs text-muted-foreground">{req.reason || '— none provided —'}</p>
          </Field>

          {req.decision_comment && (
            <Field label="Your last note">
              <p className="rounded-md border border-blue-500/20 bg-blue-500/5 p-2 text-xs text-foreground">
                {req.decision_comment}
              </p>
            </Field>
          )}

          {req.info_response && (
            <Field label="Tenant's additional information">
              <p className="rounded-md border border-violet-500/20 bg-violet-500/5 p-2 text-xs text-foreground">
                {req.info_response}
              </p>
              {req.info_responded_at && (
                <div className="mt-0.5 text-[10px] text-muted-foreground">
                  responded {new Date(req.info_responded_at).toLocaleString()}
                </div>
              )}
            </Field>
          )}

          {!open && req.decided_by_name && (
            <Field label="Decided by">
              <span className="text-xs text-muted-foreground">
                {req.decided_by_name}
                {req.decided_at ? ` · ${new Date(req.decided_at).toLocaleString()}` : ''}
              </span>
            </Field>
          )}

          {open && (
            <div>
              <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Comment (required to reject or request info)
              </label>
              <textarea
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                rows={3}
                maxLength={1000}
                placeholder="Add a note for the tenant…"
                className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
              />
            </div>
          )}

          {error && <p className="text-xs text-danger-500">{error}</p>}
        </div>

        {open && (
          <div className="shrink-0 space-y-2 border-t border-border/60 bg-muted/20 p-3">
            <div className="flex gap-2">
              <Button
                size="sm"
                className="flex-1 bg-emerald-600 font-semibold text-white hover:opacity-90"
                disabled={!!busy}
                onClick={() => void act('approve')}
              >
                {busy === 'approve' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Approve'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="flex-1 border-danger-500/40 font-semibold text-danger-600 hover:bg-danger-500/10"
                disabled={!!busy}
                onClick={() => void act('reject')}
              >
                {busy === 'reject' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Reject'}
              </Button>
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                className="flex-1 font-semibold"
                disabled={!!busy}
                onClick={() => void act('request-info')}
              >
                {busy === 'request-info' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  'Request info'
                )}
              </Button>
              {canStartReview && (
                <Button
                  size="sm"
                  variant="outline"
                  className="flex-1 font-semibold text-muted-foreground"
                  disabled={!!busy}
                  onClick={() => void act('start-review')}
                >
                  {busy === 'start-review' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    'Start review'
                  )}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
