'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Package,
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
  X,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Can } from '@/components/can';

interface Plan {
  id: number;
  code: string;
  name: string;
  description: string | null;
  priceMonthly: number;
  priceAnnual: number;
  currency: string;
  maxUsers: number | null;
  maxDevices: number | null;
  deviceModelLimit: number | null;
  allowedVendors: string[] | null;
  trialDays: number;
  isPublic: boolean;
  status: string;
  features: Record<string, boolean>;
}

const FEATURES = [
  ['manual_sync', 'Manual sync'],
  ['bulk_import', 'Bulk import'],
  ['webhooks', 'Webhooks'],
  ['manual_webhook_delivery', 'Manual webhook delivery'],
  ['punch_log_recovery', 'Punch log recovery'],
] as const;

const emptyPlan = (): Plan => ({
  id: 0,
  code: '',
  name: '',
  description: '',
  priceMonthly: 0,
  priceAnnual: 0,
  currency: 'USD',
  maxUsers: null,
  maxDevices: null,
  deviceModelLimit: null,
  allowedVendors: null,
  trialDays: 0,
  isPublic: true,
  status: 'ACTIVE',
  features: Object.fromEntries(FEATURES.map(([c]) => [c, false])) as Record<string, boolean>,
});

export default function PlansPage() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Plan | null>(null);
  const [deleting, setDeleting] = useState<Plan | null>(null);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const notify = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3500);
  };

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/plans', { cache: 'no-store' });
      if (res.ok) setPlans(await res.json());
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const save = async (p: Plan) => {
    const isNew = p.id === 0;
    const res = await fetch(isNew ? '/api/plans' : `/api/plans/${p.id}`, {
      method: isNew ? 'POST' : 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || data?.message || 'Save failed');
  };

  const fmtLimit = (v: number | null) => (v == null ? '∞' : String(v));

  return (
    <div className="space-y-6 max-w-6xl mx-auto pb-12">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <Package className="h-5 w-5 text-primary" /> Subscription Plans
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Define the packages, limits and features tenants can subscribe to.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
          </Button>
          <Can perm="plans.create">
            <Button size="sm" className="font-semibold" onClick={() => setEditing(emptyPlan())}>
              <Plus className="h-3.5 w-3.5 mr-1.5" /> New Plan
            </Button>
          </Can>
        </div>
      </div>

      {loading ? (
        <div className="p-10 text-center text-xs text-muted-foreground flex flex-col items-center gap-2">
          <RefreshCw className="h-5 w-5 animate-spin text-primary" /> Loading…
        </div>
      ) : (
        <div className="grid md:grid-cols-3 gap-4">
          {plans.map((p) => (
            <Card key={p.id} className="border-border/60 bg-card/60">
              <CardHeader className="p-4 pb-2">
                <div className="flex items-start justify-between">
                  <div>
                    <CardTitle className="text-base font-bold">{p.name}</CardTitle>
                    <div className="font-mono text-[11px] text-muted-foreground">{p.code}</div>
                  </div>
                  {p.status === 'ARCHIVED' ? (
                    <Badge variant="outline" className="text-[10px]">
                      Archived
                    </Badge>
                  ) : (
                    <Badge
                      variant="outline"
                      className="text-[10px] bg-emerald-500/10 text-emerald-600 border-emerald-500/30"
                    >
                      Active
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="p-4 pt-2 space-y-3">
                <div className="text-sm">
                  <span className="text-xl font-bold">
                    {p.currency} {p.priceMonthly}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {' '}
                    /mo · {p.currency} {p.priceAnnual} /yr
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center text-[11px]">
                  <Lim label="Users" v={fmtLimit(p.maxUsers)} />
                  <Lim label="Devices" v={fmtLimit(p.maxDevices)} />
                  <Lim label="Models" v={fmtLimit(p.deviceModelLimit)} />
                </div>
                <div className="flex flex-wrap gap-1">
                  {FEATURES.map(([c, label]) => (
                    <span
                      key={c}
                      className={`text-[10px] px-1.5 py-0.5 rounded border ${p.features[c] ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' : 'bg-muted text-muted-foreground border-border line-through opacity-60'}`}
                    >
                      {label}
                    </span>
                  ))}
                </div>
                {p.trialDays > 0 && (
                  <p className="text-[11px] text-muted-foreground">{p.trialDays}-day trial</p>
                )}
                <div className="flex items-center gap-2 pt-1">
                  <Can perm="plans.edit">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      onClick={() => setEditing({ ...p, description: p.description ?? '' })}
                    >
                      <Pencil className="h-3 w-3 mr-1" /> Edit
                    </Button>
                  </Can>
                  <Can perm="plans.delete">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs text-rose-500 border-rose-500/30"
                      onClick={() => setDeleting(p)}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </Can>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {editing && (
        <PlanDrawer
          plan={editing}
          onClose={() => setEditing(null)}
          onSave={async (p) => {
            try {
              await save(p);
              notify('Plan saved.');
              setEditing(null);
              void load();
            } catch (err) {
              notify(err instanceof Error ? err.message : 'Save failed', 'error');
            }
          }}
        />
      )}

      {deleting && (
        <ConfirmDrawer
          title="Delete plan"
          body={`Delete "${deleting.name}"? If any tenant is on it, it will be archived instead.`}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            try {
              const res = await fetch(`/api/plans/${deleting.id}`, { method: 'DELETE' });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(data?.message || 'Failed');
              notify(data.archived ? 'Plan archived (in use).' : 'Plan deleted.');
              setDeleting(null);
              void load();
            } catch (err) {
              notify(err instanceof Error ? err.message : 'Failed', 'error');
            }
          }}
        />
      )}

      {toast && (
        <div
          className={`fixed top-5 right-5 z-[60] px-4 py-3 rounded-lg shadow-2xl backdrop-blur-md flex items-center gap-2.5 text-xs font-medium border ${toast.type === 'success' ? 'bg-emerald-950/90 border-emerald-500/50 text-emerald-200' : 'bg-rose-950/90 border-rose-500/50 text-rose-200'}`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          ) : (
            <AlertCircle className="h-4 w-4 text-rose-400" />
          )}
          {toast.text}
        </div>
      )}
    </div>
  );
}

function Lim({ label, v }: { label: string; v: string }) {
  return (
    <div className="rounded border border-border/60 bg-muted/20 py-1.5">
      <div className="text-sm font-bold text-foreground">{v}</div>
      <div className="text-muted-foreground">{label}</div>
    </div>
  );
}

function PlanDrawer({
  plan,
  onClose,
  onSave,
}: {
  plan: Plan;
  onClose: () => void;
  onSave: (p: Plan) => void;
}) {
  const [p, setP] = useState<Plan>(plan);
  const [busy, setBusy] = useState(false);
  const isNew = plan.id === 0;
  const numOrNull = (s: string): number | null => (s.trim() === '' ? null : Number(s));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <Overlay title={isNew ? 'New Plan' : `Edit ${plan.name}`} onClose={onClose}>
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <F label="Name">
            <Input value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />
          </F>
          <F label="Code">
            <Input
              value={p.code}
              disabled={!isNew}
              onChange={(e) => setP({ ...p, code: e.target.value })}
              className="font-mono text-xs"
            />
          </F>
        </div>
        <F label="Description">
          <Input
            value={p.description ?? ''}
            onChange={(e) => setP({ ...p, description: e.target.value })}
          />
        </F>
        <div className="grid grid-cols-3 gap-3">
          <F label="Price / mo">
            <Input
              type="number"
              value={p.priceMonthly}
              onChange={(e) => setP({ ...p, priceMonthly: Number(e.target.value) })}
            />
          </F>
          <F label="Price / yr">
            <Input
              type="number"
              value={p.priceAnnual}
              onChange={(e) => setP({ ...p, priceAnnual: Number(e.target.value) })}
            />
          </F>
          <F label="Currency">
            <Input value={p.currency} onChange={(e) => setP({ ...p, currency: e.target.value })} />
          </F>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <F label="Max users (∞ blank)">
            <Input
              type="number"
              value={p.maxUsers ?? ''}
              onChange={(e) => setP({ ...p, maxUsers: numOrNull(e.target.value) })}
            />
          </F>
          <F label="Max devices">
            <Input
              type="number"
              value={p.maxDevices ?? ''}
              onChange={(e) => setP({ ...p, maxDevices: numOrNull(e.target.value) })}
            />
          </F>
          <F label="Device models">
            <Input
              type="number"
              value={p.deviceModelLimit ?? ''}
              onChange={(e) => setP({ ...p, deviceModelLimit: numOrNull(e.target.value) })}
            />
          </F>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <F label="Trial days">
            <Input
              type="number"
              value={p.trialDays}
              onChange={(e) => setP({ ...p, trialDays: Number(e.target.value) })}
            />
          </F>
          <F label="Allowed vendors (blank = all)">
            <Input
              value={(p.allowedVendors ?? []).join(',')}
              placeholder="HIKVISION,SUPREMA"
              onChange={(e) =>
                setP({
                  ...p,
                  allowedVendors: e.target.value.trim()
                    ? e.target.value
                        .split(',')
                        .map((v) => v.trim().toUpperCase())
                        .filter(Boolean)
                    : null,
                })
              }
            />
          </F>
        </div>
        <div>
          <label className="text-xs font-semibold text-foreground mb-1 block">Features</label>
          <div className="space-y-1.5">
            {FEATURES.map(([c, label]) => (
              <label key={c} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={!!p.features[c]}
                  onChange={(e) =>
                    setP({ ...p, features: { ...p.features, [c]: e.target.checked } })
                  }
                />
                {label}
              </label>
            ))}
          </div>
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={p.isPublic}
            onChange={(e) => setP({ ...p, isPublic: e.target.checked })}
          />{' '}
          Public (tenants can see it)
        </label>
      </div>
      <div className="border-t border-border/60 bg-muted/20 p-3 flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          size="sm"
          className="font-semibold"
          disabled={busy || !p.name.trim() || !p.code.trim()}
          onClick={() => {
            setBusy(true);
            onSave(p);
          }}
        >
          {busy ? 'Saving…' : 'Save plan'}
        </Button>
      </div>
    </Overlay>
  );
}

function ConfirmDrawer({
  title,
  body,
  onClose,
  onConfirm,
}: {
  title: string;
  body: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Overlay title={title} onClose={onClose}>
      <div className="p-4 flex-1">
        <p className="text-sm text-foreground">{body}</p>
      </div>
      <div className="border-t border-border/60 bg-muted/20 p-3 flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          size="sm"
          className="bg-rose-600 hover:bg-rose-700 text-white font-semibold"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            onConfirm();
          }}
        >
          {busy ? 'Working…' : 'Confirm'}
        </Button>
      </div>
    </Overlay>
  );
}

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-[11px] font-semibold text-foreground mb-1 block">{label}</label>
      {children}
    </div>
  );
}

function Overlay({
  title,
  children,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);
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
        className="relative h-full w-full max-w-lg bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right-[100%] duration-300"
      >
        <div className="p-4 border-b border-border/60 flex items-center justify-between bg-muted/20">
          <h2 className="text-sm font-bold text-foreground">{title}</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
