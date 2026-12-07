'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Boxes,
  CheckCircle2,
  Clock,
  PauseCircle,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Eye,
  AlertCircle,
  X,
  ChevronRight,
  ChevronLeft,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { StatTile } from '@/components/stat-tile';
import { Can } from '@/components/can';

interface Stats {
  total: number;
  active: number;
  pending: number;
  suspended: number;
  archived: number;
  unverified: number;
  pendingVerification: number;
  rejected: number;
  recentlyRegistered: number;
  trial: number;
  expired: number;
  approachingExpiration: number;
}
interface TenantRow {
  id: number;
  code: string;
  name: string;
  status: string;
  verificationStatus: string;
  verificationMethod: string | null;
  contactEmail: string | null;
  country: string | null;
  industry: string | null;
  orgCount: number;
  userCount: number;
  deviceCount: number;
  createdAt: string;
}

const PAGE = 20;

export default function TenantsPage() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [rows, setRows] = useState<TenantRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [status, setStatus] = useState('');
  const [verification, setVerification] = useState('');

  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [wizardOpen, setWizardOpen] = useState(false);
  const [action, setAction] = useState<{ tenant: TenantRow; kind: string } | null>(null);

  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const notify = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3800);
  };

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  const loadStats = useCallback(async () => {
    try {
      const res = await fetch('/api/tenant-management/stats', { cache: 'no-store' });
      if (res.ok) setStats(await res.json());
    } catch {
      /* ignore */
    }
  }, []);

  const loadList = useCallback(
    async (nextOffset: number) => {
      setRefreshing(true);
      try {
        const p = new URLSearchParams();
        if (debounced) p.set('search', debounced);
        if (status) p.set('status', status);
        if (verification) p.set('verification', verification);
        p.set('limit', String(PAGE));
        p.set('offset', String(nextOffset));
        const res = await fetch(`/api/tenant-management?${p.toString()}`, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          setRows(data.items ?? []);
          setTotal(data.total ?? 0);
          setOffset(nextOffset);
          setSelected(new Set());
        }
      } finally {
        setRefreshing(false);
        setLoading(false);
      }
    },
    [debounced, status, verification],
  );

  useEffect(() => {
    void loadStats();
  }, [loadStats]);
  useEffect(() => {
    void loadList(0);
  }, [loadList]);

  const refreshAll = () => {
    void loadStats();
    void loadList(offset);
  };

  const runAction = async (id: number, path: string, body?: unknown) => {
    const res = await fetch(`/api/tenant-management/${id}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || data?.message || 'Action failed');
    return data;
  };

  const doBulk = async (act: string) => {
    if (selected.size === 0) return;
    try {
      const res = await fetch('/api/tenant-management/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [...selected], action: act }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Bulk action failed');
      notify(`${data.summary?.succeeded ?? 0} of ${data.summary?.total ?? 0} updated.`);
      refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Bulk action failed', 'error');
    }
  };

  const allChecked = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggleAll = () => setSelected(allChecked ? new Set() : new Set(rows.map((r) => r.id)));
  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const page = Math.floor(offset / PAGE) + 1;
  const pages = Math.max(1, Math.ceil(total / PAGE));

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <Boxes className="h-5 w-5 text-primary" /> Tenant Management
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Provision, verify, and administer tenants across their lifecycle.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={refreshAll} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${refreshing ? 'animate-spin' : ''}`} />{' '}
            Refresh
          </Button>
          <Can perm="tenants.provision">
            <Button size="sm" className="font-semibold" onClick={() => setWizardOpen(true)}>
              <Plus className="h-3.5 w-3.5 mr-1.5" /> Provision Tenant
            </Button>
          </Can>
        </div>
      </div>

      {/* Stat tiles */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <StatTile
          title="Total tenants"
          value={String(stats?.total ?? '—')}
          hint="registered"
          icon={Boxes}
        />
        <StatTile
          title="Active"
          value={String(stats?.active ?? '—')}
          delta={stats ? 'live' : undefined}
          deltaType="positive"
          icon={CheckCircle2}
        />
        <StatTile
          title="Pending activation"
          value={String(stats?.pending ?? '—')}
          hint="status PENDING"
          deltaType="neutral"
          icon={Clock}
        />
        <StatTile
          title="Awaiting verification"
          value={String((stats?.unverified ?? 0) + (stats?.pendingVerification ?? 0))}
          hint="unverified/pending"
          deltaType="neutral"
          icon={ShieldCheck}
        />
        <StatTile
          title="Suspended"
          value={String(stats?.suspended ?? '—')}
          hint="needs attention"
          deltaType={stats && stats.suspended > 0 ? 'negative' : 'neutral'}
          icon={PauseCircle}
        />
      </div>
      {stats && (
        <p className="text-[11px] text-muted-foreground -mt-3">
          Subscriptions — trial:{' '}
          <span className="font-semibold text-foreground">{stats.trial ?? 0}</span> · expired:{' '}
          <span className="font-semibold text-foreground">{stats.expired ?? 0}</span> · approaching
          expiry:{' '}
          <span className="font-semibold text-foreground">{stats.approachingExpiration ?? 0}</span>
        </p>
      )}

      {/* Filters */}
      <Card className="border-border/60 bg-card/60 backdrop-blur-md shadow-sm">
        <CardContent className="p-3 flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="h-3.5 w-3.5 absolute left-2.5 top-2.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, code, email…"
              className="h-8 pl-8 text-xs w-56"
            />
          </div>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="h-8 px-2 rounded-md border border-input bg-background text-xs"
          >
            <option value="">All statuses</option>
            {['PENDING', 'ACTIVE', 'SUSPENDED', 'ARCHIVED'].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            value={verification}
            onChange={(e) => setVerification(e.target.value)}
            className="h-8 px-2 rounded-md border border-input bg-background text-xs"
          >
            <option value="">All verification</option>
            {['UNVERIFIED', 'PENDING', 'VERIFIED', 'REJECTED'].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          {(status || verification || search) && (
            <button
              onClick={() => {
                setStatus('');
                setVerification('');
                setSearch('');
              }}
              className="text-xs text-muted-foreground underline"
            >
              Reset
            </button>
          )}
        </CardContent>
      </Card>

      {/* Bulk toolbar */}
      {selected.size > 0 && (
        <Card className="border-primary/40 bg-primary/5">
          <CardContent className="p-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold">{selected.size} selected</span>
            <Can perm="tenants.verify">
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => doBulk('verify')}
              >
                Verify
              </Button>
            </Can>
            <Can perm="tenants.suspend">
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => doBulk('activate')}
              >
                Activate
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => doBulk('suspend')}
              >
                Suspend
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => doBulk('archive')}
              >
                Archive
              </Button>
            </Can>
            <button
              className="text-muted-foreground underline ml-auto"
              onClick={() => setSelected(new Set())}
            >
              Clear
            </button>
          </CardContent>
        </Card>
      )}

      {/* Table */}
      <Card className="border-border/60 bg-card/60 backdrop-blur-md shadow-sm">
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm font-semibold">
            {total} tenant{total === 1 ? '' : 's'}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="p-10 text-center text-xs text-muted-foreground flex flex-col items-center gap-2">
              <RefreshCw className="h-5 w-5 animate-spin text-primary" /> Loading…
            </div>
          ) : rows.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <Boxes className="h-8 w-8 mx-auto text-muted-foreground" />
              <p className="text-sm font-semibold">No tenants match</p>
              <p className="text-xs text-muted-foreground">
                Adjust your filters or provision a new tenant.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border/60 text-[11px] uppercase text-muted-foreground">
                  <tr>
                    <th className="p-3 w-8">
                      <input type="checkbox" checked={allChecked} onChange={toggleAll} />
                    </th>
                    <th className="p-3 text-left">Tenant</th>
                    <th className="p-3 text-left">Status</th>
                    <th className="p-3 text-left">Verification</th>
                    <th className="p-3 text-left">Resources</th>
                    <th className="p-3 text-left">Created</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-b border-border/40 hover:bg-muted/30">
                      <td className="p-3">
                        <input
                          type="checkbox"
                          checked={selected.has(r.id)}
                          onChange={() => toggle(r.id)}
                        />
                      </td>
                      <td className="p-3">
                        <Link
                          href={`/tenants/${r.id}`}
                          className="font-semibold text-foreground hover:underline"
                        >
                          {r.name}
                        </Link>
                        <div className="font-mono text-[11px] text-muted-foreground">{r.code}</div>
                      </td>
                      <td className="p-3">
                        <StatusBadge status={r.status} />
                      </td>
                      <td className="p-3">
                        <VerifyBadge status={r.verificationStatus} method={r.verificationMethod} />
                      </td>
                      <td className="p-3 text-[11px] text-muted-foreground">
                        {r.orgCount} org · {r.userCount} user · {r.deviceCount} dev
                      </td>
                      <td className="p-3 text-[11px] text-muted-foreground">
                        {r.createdAt ? new Date(r.createdAt).toLocaleDateString() : '—'}
                      </td>
                      <td className="p-3">
                        <div className="flex items-center justify-end gap-1">
                          <Link
                            href={`/tenants/${r.id}`}
                            title="Open"
                            className="p-1.5 rounded-md border border-border hover:bg-muted text-muted-foreground hover:text-foreground"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </Link>
                          <Can perm="tenants.verify">
                            {r.verificationStatus !== 'VERIFIED' && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-[11px]"
                                onClick={() => setAction({ tenant: r, kind: 'verify' })}
                              >
                                Verify
                              </Button>
                            )}
                          </Can>
                          <Can perm="tenants.suspend">
                            {r.status === 'SUSPENDED' ? (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-[11px]"
                                onClick={() => setAction({ tenant: r, kind: 'reactivate' })}
                              >
                                Reactivate
                              </Button>
                            ) : r.status === 'ACTIVE' ? (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-[11px] text-amber-600 border-amber-500/30"
                                onClick={() => setAction({ tenant: r, kind: 'suspend' })}
                              >
                                Suspend
                              </Button>
                            ) : null}
                          </Can>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Pagination */}
      {total > PAGE && (
        <div className="flex items-center justify-center gap-3 text-xs">
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => loadList(offset - PAGE)}
          >
            <ChevronLeft className="h-3.5 w-3.5" /> Prev
          </Button>
          <span className="text-muted-foreground">
            Page {page} of {pages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= pages}
            onClick={() => loadList(offset + PAGE)}
          >
            Next <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {wizardOpen && (
        <ProvisionWizard
          onClose={() => setWizardOpen(false)}
          onDone={(msg) => {
            setWizardOpen(false);
            notify(msg);
            refreshAll();
          }}
          onError={(m) => notify(m, 'error')}
        />
      )}

      {action && (
        <ActionDialog
          action={action}
          onClose={() => setAction(null)}
          onConfirm={async (note) => {
            try {
              const { tenant, kind } = action;
              if (kind === 'verify')
                await runAction(tenant.id, 'verify', { decision: 'VERIFY', note });
              else await runAction(tenant.id, kind, { note });
              notify('Done.');
              setAction(null);
              refreshAll();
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

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    ACTIVE: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
    PENDING: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30',
    SUSPENDED: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30',
    ARCHIVED: 'bg-muted text-muted-foreground border-border',
  };
  return (
    <Badge variant="outline" className={`text-[10px] ${map[status] ?? ''}`}>
      {status}
    </Badge>
  );
}
function VerifyBadge({ status, method }: { status: string; method: string | null }) {
  const map: Record<string, string> = {
    VERIFIED: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
    PENDING: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30',
    UNVERIFIED: 'bg-muted text-muted-foreground border-border',
    REJECTED: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30',
  };
  return (
    <Badge variant="outline" className={`text-[10px] ${map[status] ?? ''}`}>
      {status}
      {status === 'VERIFIED' && method ? ` · ${method}` : ''}
    </Badge>
  );
}

// --------------------------- Action dialog ---------------------------
function ActionDialog({
  action,
  onClose,
  onConfirm,
}: {
  action: { tenant: TenantRow; kind: string };
  onClose: () => void;
  onConfirm: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const label = action.kind[0].toUpperCase() + action.kind.slice(1);
  return (
    <Drawer title={`${label} tenant`} onClose={onClose}>
      <div className="p-4 space-y-3">
        <p className="text-sm text-foreground">
          {label} <span className="font-semibold">{action.tenant.name}</span>?
        </p>
        <div>
          <label className="text-xs font-semibold text-foreground mb-1 block">
            Note (optional, audited)
          </label>
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Reason / reference"
          />
        </div>
      </div>
      <div className="border-t border-border/60 bg-muted/20 p-3 flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          size="sm"
          className="font-semibold"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            onConfirm(note);
          }}
        >
          {busy ? 'Working…' : `Confirm ${label}`}
        </Button>
      </div>
    </Drawer>
  );
}

// --------------------------- Provision wizard ---------------------------
const STEPS = ['Organization', 'Administrator', 'Subscription', 'Configuration', 'Review'];

function ProvisionWizard({
  onClose,
  onDone,
  onError,
}: {
  onClose: () => void;
  onDone: (msg: string) => void;
  onError: (m: string) => void;
}) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({
    organizationName: '',
    tenantCode: '',
    subdomain: '',
    businessType: '',
    industry: '',
    registrationNumber: '',
    orgEmail: '',
    phone: '',
    website: '',
    country: '',
    address: '',
    timezone: 'UTC',
    currency: '',
    adminFullName: '',
    adminEmail: '',
    verifyMethod: 'EMAIL' as 'EMAIL' | 'DIRECT',
    verificationNote: '',
  });
  const set = (k: keyof typeof f, v: string) => setF((s) => ({ ...s, [k]: v }));

  const canNext = useMemo(() => {
    if (step === 0) return f.organizationName.trim().length > 0;
    if (step === 1)
      return f.adminFullName.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.adminEmail.trim());
    return true;
  }, [step, f]);

  const submit = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/tenant-management', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(f),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || data?.message || 'Provisioning failed');
      onDone(`Tenant provisioned — invite sent to ${f.adminEmail}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Provisioning failed');
      setBusy(false);
    }
  };

  return (
    <Drawer
      title="Provision Tenant"
      subtitle={`Step ${step + 1} of ${STEPS.length} · ${STEPS[step]}`}
      onClose={onClose}
      wide
    >
      {/* Stepper */}
      <div className="flex items-center gap-1 px-4 pt-3">
        {STEPS.map((s, i) => (
          <div
            key={s}
            className={`h-1 flex-1 rounded-full ${i <= step ? 'bg-primary' : 'bg-muted'}`}
          />
        ))}
      </div>
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {step === 0 && (
          <div className="grid grid-cols-2 gap-3">
            <WField
              label="Organization name *"
              value={f.organizationName}
              onChange={(v) => set('organizationName', v)}
            />
            <WField
              label="Tenant code (optional)"
              value={f.tenantCode}
              onChange={(v) => set('tenantCode', v)}
              placeholder="auto-generated"
              mono
            />
            <WField
              label="Workspace subdomain (optional)"
              value={f.subdomain}
              onChange={(v) => set('subdomain', v.toLowerCase())}
              placeholder="auto-generated"
              mono
            />
            <WField
              label="Business type"
              value={f.businessType}
              onChange={(v) => set('businessType', v)}
            />
            <WField label="Industry" value={f.industry} onChange={(v) => set('industry', v)} />
            <WField
              label="Registration number"
              value={f.registrationNumber}
              onChange={(v) => set('registrationNumber', v)}
            />
            <WField
              label="Organization email"
              value={f.orgEmail}
              onChange={(v) => set('orgEmail', v)}
            />
            <WField label="Phone" value={f.phone} onChange={(v) => set('phone', v)} />
            <WField label="Website" value={f.website} onChange={(v) => set('website', v)} />
            <WField label="Country" value={f.country} onChange={(v) => set('country', v)} />
            <WField
              label="Currency"
              value={f.currency}
              onChange={(v) => set('currency', v)}
              placeholder="ETB / USD"
            />
            <div className="col-span-2">
              <WField label="Address" value={f.address} onChange={(v) => set('address', v)} />
            </div>
          </div>
        )}
        {step === 1 && (
          <div className="space-y-3">
            <WField
              label="Administrator full name *"
              value={f.adminFullName}
              onChange={(v) => set('adminFullName', v)}
            />
            <WField
              label="Administrator email *"
              value={f.adminEmail}
              onChange={(v) => set('adminEmail', v)}
              placeholder="admin@company.com"
            />
            <p className="text-[11px] text-muted-foreground">
              The admin receives a secure invitation to set their password. No plaintext password is
              stored.
            </p>
          </div>
        )}
        {step === 2 && (
          <div className="rounded-lg border border-dashed border-border p-6 text-center space-y-2">
            <p className="text-sm font-semibold text-foreground">Subscription assignment</p>
            <p className="text-xs text-muted-foreground">
              Plans, limits, trials and billing arrive in Phase 3. New tenants start with no plan
              and full access; you can assign a plan here once Phase 3 ships.
            </p>
          </div>
        )}
        {step === 3 && (
          <div className="space-y-3">
            <WField
              label="Time zone"
              value={f.timezone}
              onChange={(v) => set('timezone', v)}
              placeholder="UTC / Africa/Addis_Ababa"
            />
            <div>
              <label className="text-xs font-semibold text-foreground mb-1 block">
                Verification method
              </label>
              <select
                value={f.verifyMethod}
                onChange={(e) => set('verifyMethod', e.target.value)}
                className="w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="EMAIL">
                  Email — tenant verifies when the admin accepts the invite
                </option>
                <option value="DIRECT">Direct — verify the organization now (audited)</option>
              </select>
            </div>
            {f.verifyMethod === 'DIRECT' && (
              <WField
                label="Verification note"
                value={f.verificationNote}
                onChange={(v) => set('verificationNote', v)}
                placeholder="e.g. verified business docs"
              />
            )}
          </div>
        )}
        {step === 4 && (
          <div className="space-y-2 text-sm">
            <Row k="Organization" v={f.organizationName} />
            <Row k="Tenant code" v={f.tenantCode || '(auto)'} />
            <Row k="Subdomain" v={f.subdomain || '(auto)'} />
            <Row k="Industry" v={f.industry || '—'} />
            <Row k="Admin" v={`${f.adminFullName} <${f.adminEmail}>`} />
            <Row k="Time zone" v={f.timezone} />
            <Row
              k="Verification"
              v={f.verifyMethod === 'DIRECT' ? 'Direct (now)' : 'Email (on invite accept)'}
            />
            <p className="text-[11px] text-muted-foreground pt-2">
              Provisioning is transactional — the tenant, its root organization, the admin account
              and role are created together, or not at all.
            </p>
          </div>
        )}
      </div>
      <div className="border-t border-border/60 bg-muted/20 p-3 flex items-center justify-between gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={step === 0 || busy}
          onClick={() => setStep((s) => s - 1)}
        >
          <ChevronLeft className="h-3.5 w-3.5 mr-1" /> Back
        </Button>
        {step < STEPS.length - 1 ? (
          <Button
            size="sm"
            className="font-semibold"
            disabled={!canNext}
            onClick={() => setStep((s) => s + 1)}
          >
            Next <ChevronRight className="h-3.5 w-3.5 ml-1" />
          </Button>
        ) : (
          <Button size="sm" className="font-semibold" disabled={busy} onClick={submit}>
            {busy ? 'Provisioning…' : 'Provision & invite'}
          </Button>
        )}
      </div>
    </Drawer>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-4 border-b border-border/40 py-1.5">
      <span className="text-muted-foreground text-xs">{k}</span>
      <span className="text-foreground text-xs font-medium text-right">{v}</span>
    </div>
  );
}
function WField({
  label,
  value,
  onChange,
  placeholder,
  mono,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  mono?: boolean;
}) {
  return (
    <div>
      <label className="text-xs font-semibold text-foreground mb-1 block">{label}</label>
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={mono ? 'font-mono text-xs' : ''}
      />
    </div>
  );
}

// --------------------------- Drawer ---------------------------
function Drawer({
  title,
  subtitle,
  children,
  onClose,
  wide,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
        onClick={onClose}
        aria-hidden
      />
      <div
        role="dialog"
        aria-modal="true"
        className={`relative h-full w-full ${wide ? 'max-w-xl' : 'max-w-md'} bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right-[100%] duration-300`}
      >
        <div className="p-4 border-b border-border/60 flex items-center justify-between bg-muted/20 shrink-0">
          <div>
            <h2 className="text-sm font-bold text-foreground">{title}</h2>
            {subtitle && <p className="text-[11px] text-muted-foreground">{subtitle}</p>}
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
