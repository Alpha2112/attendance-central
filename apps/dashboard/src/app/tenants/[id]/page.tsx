'use client';
/* eslint-disable @typescript-eslint/no-explicit-any */
// This page consumes a dynamic tenant-detail aggregate; rows are rendered loosely.

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ArrowLeft,
  RefreshCw,
  ShieldCheck,
  PauseCircle,
  PlayCircle,
  Archive,
  Mail,
  Building2,
  Users,
  Cpu,
  Send,
  History,
  CheckCircle2,
  AlertCircle,
  X,
  Copy,
  Eye,
  Globe,
  ExternalLink,
  Check,
  Pencil,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Can } from '@/components/can';
import { rootDomainOf } from '@/lib/host';
import { copyText } from '@/lib/clipboard';

type Detail = any;

const TABS = [
  'Overview',
  'Subscription',
  'Profile',
  'Domains',
  'Users',
  'Devices',
  'Webhooks',
  'History',
] as const;

export default function TenantDetailPage() {
  const id = Number(useParams().id);
  const [d, setD] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<(typeof TABS)[number]>('Overview');
  const [action, setAction] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const notify = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3800);
  };

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/tenant-management/${id}`, { cache: 'no-store' });
      if (res.ok) setD(await res.json());
      else notify('Could not load tenant', 'error');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (path: string, body?: unknown) => {
    const res = await fetch(`/api/tenant-management/${id}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || data?.message || 'Action failed');
    return data;
  };

  const resendInvite = async () => {
    try {
      const data = await run('reset-invite');
      notify(`Invite re-sent to ${data.email}.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed', 'error');
    }
  };

  const impersonate = async () => {
    try {
      const res = await fetch(`/api/platform/impersonate/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const msg =
          (await res.json().catch(() => ({})))?.error?.message || 'Failed to start impersonation.';
        throw new Error(msg);
      }
      // The next request resolves as the tenant; land on the tenant dashboard.
      window.location.href = '/';
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to start impersonation.', 'error');
    }
  };

  const verifyAdminEmail = async () => {
    try {
      const data = await run('verify-admin-email');
      notify(`Admin email verified (${data.verified} account(s)). They can now sign in.`);
      void load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed', 'error');
    }
  };

  if (loading) {
    return (
      <div className="p-10 text-center text-xs text-muted-foreground flex flex-col items-center gap-2">
        <RefreshCw className="h-5 w-5 animate-spin text-primary" /> Loading tenant…
      </div>
    );
  }
  if (!d) {
    return (
      <div className="p-10 text-center space-y-3">
        <p className="text-sm">Tenant not found.</p>
        <Link href="/tenants" className="text-xs underline">
          Back to tenants
        </Link>
      </div>
    );
  }

  const v = d.verification;
  return (
    <div className="space-y-5 max-w-6xl mx-auto pb-12">
      <Link
        href="/tenants"
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> All tenants
      </Link>

      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">{d.name}</h1>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] text-muted-foreground">{d.code}</span>
            <StatusBadge status={d.status} />
            <VerifyBadge status={v.status} method={v.method} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Can perm="tenants.verify">
            {v.status !== 'VERIFIED' && (
              <Button size="sm" variant="outline" onClick={() => setAction('verify')}>
                <ShieldCheck className="h-3.5 w-3.5 mr-1.5" /> Verify
              </Button>
            )}
            {v.status !== 'REJECTED' && v.status !== 'VERIFIED' && (
              <Button
                size="sm"
                variant="outline"
                className="text-danger-600 border-danger-500/30"
                onClick={() => setAction('reject')}
              >
                Reject
              </Button>
            )}
          </Can>
          <Can perm="tenants.suspend">
            {d.status === 'SUSPENDED' ? (
              <Button size="sm" variant="outline" onClick={() => setAction('reactivate')}>
                <PlayCircle className="h-3.5 w-3.5 mr-1.5" /> Reactivate
              </Button>
            ) : d.status === 'ACTIVE' ? (
              <Button
                size="sm"
                variant="outline"
                className="text-amber-600 border-amber-500/30"
                onClick={() => setAction('suspend')}
              >
                <PauseCircle className="h-3.5 w-3.5 mr-1.5" /> Suspend
              </Button>
            ) : d.status === 'PENDING' ? (
              <Button size="sm" variant="outline" onClick={() => setAction('activate')}>
                <PlayCircle className="h-3.5 w-3.5 mr-1.5" /> Activate
              </Button>
            ) : null}
            {d.status !== 'ARCHIVED' && (
              <Button
                size="sm"
                variant="outline"
                className="text-muted-foreground"
                onClick={() => setAction('archive')}
              >
                <Archive className="h-3.5 w-3.5 mr-1.5" /> Archive
              </Button>
            )}
          </Can>
          <Can perm="tenants.verify">
            <Button size="sm" variant="outline" onClick={verifyAdminEmail}>
              <Mail className="h-3.5 w-3.5 mr-1.5" /> Verify admin email
            </Button>
          </Can>
          <Can perm="tenants.provision">
            <Button size="sm" variant="outline" onClick={resendInvite}>
              <Mail className="h-3.5 w-3.5 mr-1.5" /> Re-invite admin
            </Button>
          </Can>
          <Can perm="platform.impersonate">
            <Button
              size="sm"
              variant="outline"
              className="text-violet-600 hover:text-violet-700"
              onClick={impersonate}
              title="Enter a read-only support view of this tenant"
            >
              <Eye className="h-3.5 w-3.5 mr-1.5" /> View as tenant
            </Button>
          </Can>
        </div>
      </div>

      {/* Quick stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Mini icon={Building2} label="Organizations" value={d.organizations?.length ?? 0} />
        <Mini icon={Users} label="Users" value={d.users?.length ?? 0} />
        <Mini icon={Cpu} label="Devices" value={d.devices?.length ?? 0} />
        <Mini icon={Send} label="Punch logs" value={d.punchStats?.total ?? 0} />
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-border/60 overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-3 py-2 text-xs font-medium border-b-2 -mb-px whitespace-nowrap ${tab === t ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === 'Overview' && (
        <div className="grid md:grid-cols-2 gap-4">
          <Section title="Verification">
            <KV k="Status" v={v.status} />
            <KV k="Method" v={v.method ?? '—'} />
            <KV k="Verified at" v={v.verifiedAt ? new Date(v.verifiedAt).toLocaleString() : '—'} />
            <KV k="Verified by" v={v.verifiedBy ?? '—'} />
            <KV k="Note" v={v.note ?? '—'} />
          </Section>
          <Section title="Lifecycle">
            <KV k="Status" v={d.status} />
            <KV
              k="Created"
              v={d.lifecycle?.createdAt ? new Date(d.lifecycle.createdAt).toLocaleString() : '—'}
            />
            <KV
              k="Suspended"
              v={
                d.lifecycle?.suspendedAt ? new Date(d.lifecycle.suspendedAt).toLocaleString() : '—'
              }
            />
            <KV
              k="Archived"
              v={d.lifecycle?.archivedAt ? new Date(d.lifecycle.archivedAt).toLocaleString() : '—'}
            />
          </Section>
          <Section title="Subscription" muted>
            <p className="text-xs text-muted-foreground">
              Manage this tenant&rsquo;s plan, limits, usage and billing in the{' '}
              <button className="underline text-foreground" onClick={() => setTab('Subscription')}>
                Subscription
              </button>{' '}
              tab.
            </p>
          </Section>
        </div>
      )}
      {tab === 'Subscription' && <SubscriptionTab tenantId={id} onToast={notify} />}
      {tab === 'Profile' && (
        <Section title="Organization profile">
          <div className="grid md:grid-cols-2 gap-x-8">
            <KV k="Business type" v={d.profile?.businessType ?? '—'} />
            <KV k="Industry" v={d.profile?.industry ?? '—'} />
            <KV k="Registration no." v={d.profile?.registrationNumber ?? '—'} />
            <KV k="Contact email" v={d.profile?.contactEmail ?? '—'} />
            <KV k="Org email" v={d.profile?.orgEmail ?? '—'} />
            <KV k="Phone" v={d.profile?.phone ?? '—'} />
            <KV k="Website" v={d.profile?.website ?? '—'} />
            <KV k="Country" v={d.profile?.country ?? '—'} />
            <KV k="Time zone" v={d.profile?.timezone ?? '—'} />
            <KV k="Currency" v={d.profile?.currency ?? '—'} />
            <KV k="Address" v={d.profile?.address ?? '—'} />
          </div>
        </Section>
      )}
      {tab === 'Domains' && <DomainsTab tenant={d} onToast={notify} onReload={load} />}
      {tab === 'Users' && (
        <Card className="border-border/60 bg-card/60">
          <CardContent className="p-0">
            {(d.users ?? []).length === 0 ? (
              <p className="p-8 text-center text-xs text-muted-foreground">No users yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-border/60 text-[11px] uppercase text-muted-foreground">
                    <tr>
                      <th className="p-3 text-left">Name</th>
                      <th className="p-3 text-left">Email</th>
                      <th className="p-3 text-left">Roles</th>
                      <th className="p-3 text-left">Status</th>
                      <th className="p-3 text-left">Email</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(d.users ?? []).map((u: any) => (
                      <tr key={u.id} className="border-b border-border/40">
                        <td className="p-3 text-xs font-medium text-foreground">{u.full_name}</td>
                        <td className="p-3 text-xs break-all">{u.email}</td>
                        <td className="p-3 text-xs text-muted-foreground">{u.roles ?? '—'}</td>
                        <td className="p-3">
                          <Badge variant="outline" className="text-[10px]">
                            {u.status}
                          </Badge>
                        </td>
                        <td className="p-3">
                          {u.email_verified_at ? (
                            <Badge
                              variant="outline"
                              className="text-[10px] bg-emerald-500/10 text-emerald-600 border-emerald-500/30"
                            >
                              Verified
                            </Badge>
                          ) : (
                            <Badge
                              variant="outline"
                              className="text-[10px] bg-amber-500/10 text-amber-600 border-amber-500/30"
                            >
                              Unverified
                            </Badge>
                          )}
                        </td>
                        <td className="p-3 text-right">
                          <Can
                            perm="tenants.verify"
                            fallback={
                              <span className="text-[11px] text-muted-foreground">
                                {u.email_verified_at ? 'No action needed' : '—'}
                              </span>
                            }
                          >
                            {u.email_verified_at ? (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-[11px] text-amber-600 hover:text-amber-700"
                                onClick={async () => {
                                  try {
                                    const data = await run(`users/${u.id}/verify-email`, {
                                      verified: false,
                                    });
                                    notify(
                                      `Un-verified ${data.email}. Login is blocked until re-verified.`,
                                    );
                                    void load();
                                  } catch (err) {
                                    notify(err instanceof Error ? err.message : 'Failed', 'error');
                                  }
                                }}
                              >
                                Unverify
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-[11px]"
                                onClick={async () => {
                                  try {
                                    const data = await run(`users/${u.id}/verify-email`, {
                                      verified: true,
                                    });
                                    notify(`Verified ${data.email}.`);
                                    void load();
                                  } catch (err) {
                                    notify(err instanceof Error ? err.message : 'Failed', 'error');
                                  }
                                }}
                              >
                                Verify email
                              </Button>
                            )}
                          </Can>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}
      {tab === 'Devices' && (
        <SimpleTable
          cols={['Code', 'Name', 'Vendor', 'Status']}
          rows={(d.devices ?? []).map((x: any) => [x.device_code, x.name, x.vendor, x.status])}
          empty="No devices registered."
        />
      )}
      {tab === 'Webhooks' && (
        <SimpleTable
          cols={['Name', 'Type', 'Endpoint', 'Status']}
          rows={(d.webhooks ?? []).map((w: any) => [
            w.name,
            w.target_type,
            w.endpoint_url,
            w.status,
          ])}
          empty="No webhook subscriptions."
        />
      )}
      {tab === 'History' && (
        <Section title="Verification & activity history">
          {(d.history ?? []).length === 0 ? (
            <p className="text-xs text-muted-foreground">No recorded activity yet.</p>
          ) : (
            <ul className="space-y-2">
              {d.history.map((h: any, i: number) => (
                <li
                  key={i}
                  className="flex items-start gap-2 text-xs border-b border-border/40 pb-2"
                >
                  <History className="h-3.5 w-3.5 mt-0.5 text-muted-foreground shrink-0" />
                  <div>
                    <span className="font-semibold text-foreground">{h.action}</span>
                    <span className="text-muted-foreground">
                      {' '}
                      · {h.actor_name ?? 'system'} ·{' '}
                      {h.created_at ? new Date(h.created_at).toLocaleString() : ''}
                    </span>
                    {h.description && <p className="text-muted-foreground">{h.description}</p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {action && (
        <ActionDrawer
          action={action}
          name={d.name}
          onClose={() => setAction(null)}
          onConfirm={async (note) => {
            try {
              if (action === 'verify') await run('verify', { decision: 'VERIFY', note });
              else if (action === 'reject') await run('verify', { decision: 'REJECT', note });
              else await run(action, { note });
              notify('Done.');
              setAction(null);
              void load();
            } catch (err) {
              notify(err instanceof Error ? err.message : 'Failed', 'error');
            }
          }}
        />
      )}

      {toast && (
        <div
          className={`fixed top-5 right-5 z-[60] px-4 py-3 rounded-lg shadow-2xl backdrop-blur-md flex items-center gap-2.5 text-xs font-medium border ${toast.type === 'success' ? 'bg-emerald-950/90 border-emerald-500/50 text-emerald-200' : 'bg-danger-950/90 border-danger-500/50 text-danger-200'}`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          ) : (
            <AlertCircle className="h-4 w-4 text-danger-400" />
          )}
          {toast.text}
        </div>
      )}
    </div>
  );
}

function Mini({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: number;
}) {
  return (
    <Card className="border-border/60 bg-card/60">
      <CardContent className="p-3 flex items-center gap-3">
        <div className="p-2 rounded-lg bg-primary/10 text-primary border border-primary/20">
          <Icon className="h-4 w-4" />
        </div>
        <div>
          <div className="text-lg font-bold text-foreground">{value}</div>
          <div className="text-[11px] text-muted-foreground">{label}</div>
        </div>
      </CardContent>
    </Card>
  );
}
function Section({
  title,
  children,
  muted,
}: {
  title: string;
  children: React.ReactNode;
  muted?: boolean;
}) {
  return (
    <Card className={`border-border/60 ${muted ? 'bg-muted/20' : 'bg-card/60'}`}>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-sm font-semibold">{title}</CardTitle>
      </CardHeader>
      <CardContent className="p-4 pt-2 space-y-1">{children}</CardContent>
    </Card>
  );
}
function KV({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-4 py-1 border-b border-border/30 last:border-0">
      <span className="text-[11px] text-muted-foreground">{k}</span>
      <span className="text-xs text-foreground font-medium text-right break-all">{v}</span>
    </div>
  );
}
function SimpleTable({
  cols,
  rows,
  empty,
}: {
  cols: string[];
  rows: (string | number)[][];
  empty: string;
}) {
  return (
    <Card className="border-border/60 bg-card/60">
      <CardContent className="p-0">
        {rows.length === 0 ? (
          <p className="p-8 text-center text-xs text-muted-foreground">{empty}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-border/60 text-[11px] uppercase text-muted-foreground">
                <tr>
                  {cols.map((c) => (
                    <th key={c} className="p-3 text-left">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-b border-border/40">
                    {r.map((cell, j) => (
                      <td key={j} className="p-3 text-xs text-foreground break-all">
                        {String(cell ?? '—')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    ACTIVE: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
    PENDING: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30',
    SUSPENDED: 'bg-danger-500/10 text-danger-600 dark:text-danger-400 border-danger-500/30',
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
    REJECTED: 'bg-danger-500/10 text-danger-600 dark:text-danger-400 border-danger-500/30',
  };
  return (
    <Badge variant="outline" className={`text-[10px] ${map[status] ?? ''}`}>
      {status}
      {status === 'VERIFIED' && method ? ` · ${method}` : ''}
    </Badge>
  );
}

function SubscriptionTab({
  tenantId,
  onToast,
}: {
  tenantId: number;
  onToast: (t: string, type?: 'success' | 'error') => void;
}) {
  const [data, setData] = useState<any>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [codes, setCodes] = useState<any[]>([]);
  const [billing, setBilling] = useState<any>({ payments: [], invoices: [] });
  const [loading, setLoading] = useState(true);
  const [assignOpen, setAssignOpen] = useState(false);
  const [genOpen, setGenOpen] = useState(false);
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<'extend' | 'cancel' | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, p, c, b] = await Promise.all([
        fetch(`/api/subscriptions/tenant/${tenantId}`, { cache: 'no-store' }),
        fetch('/api/plans', { cache: 'no-store' }),
        fetch(`/api/activation-codes/tenant/${tenantId}`, { cache: 'no-store' }),
        fetch(`/api/payments/tenant/${tenantId}`, { cache: 'no-store' }),
      ]);
      if (s.ok) setData(await s.json());
      if (p.ok) setPlans(await p.json());
      if (c.ok) setCodes(await c.json());
      if (b.ok) setBilling(await b.json());
    } finally {
      setLoading(false);
    }
  }, [tenantId]);
  useEffect(() => {
    void load();
  }, [load]);

  const post = async (path: string, body?: unknown) => {
    const res = await fetch(`/api/subscriptions/tenant/${tenantId}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d?.error?.message || d?.message || 'Action failed');
  };

  if (loading) return <p className="text-xs text-muted-foreground p-4">Loading subscription…</p>;
  const e = data?.entitlements;
  const u = data?.usage;

  return (
    <div className="space-y-4">
      <Section title="Current plan">
        {e?.hasSubscription ? (
          <div className="space-y-1">
            <KV k="Plan" v={`${e.planName ?? e.planCode} (${e.status})`} />
            <KV k="Billing" v={e.billingCycle ?? '—'} />
            <KV
              k="Renews / ends"
              v={e.currentPeriodEnd ? new Date(e.currentPeriodEnd).toLocaleDateString() : '—'}
            />
            <KV k="Usable now" v={e.active ? 'Yes' : 'No — expired'} />
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No subscription — this tenant currently has unlimited access. Assign a plan to apply
            limits.
          </p>
        )}
        <div className="flex flex-wrap gap-2 pt-3">
          <Can perm="subscriptions.manage">
            <Button size="sm" variant="outline" onClick={() => setAssignOpen(true)}>
              {e?.hasSubscription ? 'Change plan' : 'Assign plan'}
            </Button>
            {e?.hasSubscription && (
              <>
                <Button size="sm" variant="outline" onClick={() => setConfirmAction('extend')}>
                  Extend 30d
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="text-amber-600 border-amber-500/30"
                  onClick={() => setConfirmAction('cancel')}
                >
                  Cancel
                </Button>
              </>
            )}
          </Can>
        </div>
      </Section>

      <Section title="Usage vs limits">
        <UsageBar label="Users" used={u?.users ?? 0} max={e?.maxUsers} />
        <UsageBar label="Devices" used={u?.devices ?? 0} max={e?.maxDevices} />
        <UsageBar label="Device models" used={u?.deviceModels ?? 0} max={e?.deviceModelLimit} />
        <KV k="Punch logs" v={String(u?.punchLogs ?? 0)} />
      </Section>

      <Section title="Features">
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(e?.features ?? {}).map(([k, on]) => (
            <span
              key={k}
              className={`text-[10px] px-1.5 py-0.5 rounded border ${on ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' : 'bg-muted text-muted-foreground border-border line-through opacity-60'}`}
            >
              {k}
            </span>
          ))}
        </div>
      </Section>

      <Section title="Activation codes">
        <div className="flex items-center justify-between mb-2">
          <p className="text-[11px] text-muted-foreground">
            Generate a code the tenant admin redeems to activate (and optionally subscribe).
          </p>
          <Can perm="tenants.provision">
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => setGenOpen(true)}
            >
              Generate code
            </Button>
          </Can>
        </div>
        {codes.length === 0 ? (
          <p className="text-xs text-muted-foreground">No activation codes issued.</p>
        ) : (
          <ul className="space-y-1">
            {codes.map((c: any) => (
              <li
                key={c.id}
                className="flex items-center gap-2 text-xs border-b border-border/40 py-1.5"
              >
                <span className="font-mono text-foreground">{c.code_prefix}-····</span>
                <Badge variant="outline" className="text-[10px]">
                  {c.status}
                </Badge>
                {c.plan_code && <span className="text-muted-foreground">{c.plan_code}</span>}
                <span className="text-muted-foreground ml-auto">
                  {c.expires_at ? `exp ${new Date(c.expires_at).toLocaleDateString()}` : ''}
                </span>
                {c.status === 'ACTIVE' && (
                  <Can perm="tenants.provision">
                    <button
                      className="text-danger-500 hover:underline"
                      onClick={async () => {
                        try {
                          const res = await fetch(`/api/activation-codes/${c.id}/revoke`, {
                            method: 'POST',
                          });
                          if (!res.ok) throw new Error('Failed');
                          onToast('Code revoked.');
                          void load();
                        } catch {
                          onToast('Could not revoke', 'error');
                        }
                      }}
                    >
                      Revoke
                    </button>
                  </Can>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Billing history">
        {billing.invoices.length === 0 && billing.payments.length === 0 ? (
          <p className="text-xs text-muted-foreground">No payments or invoices yet.</p>
        ) : (
          <ul className="space-y-1">
            {billing.invoices.map((inv: any, i: number) => (
              <li
                key={i}
                className="flex items-center gap-2 text-xs border-b border-border/40 py-1.5"
              >
                <span className="font-mono text-foreground">{inv.number}</span>
                <span className="text-muted-foreground">{inv.plan_code ?? ''}</span>
                <span className="ml-auto">
                  {inv.currency} {inv.amount}
                </span>
                <Badge
                  variant="outline"
                  className="text-[10px] bg-emerald-500/10 text-emerald-600 border-emerald-500/30"
                >
                  {inv.status}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {confirmAction && (
        <SubscriptionConfirmDrawer
          action={confirmAction}
          planName={e?.planName ?? e?.planCode ?? null}
          periodEnd={e?.currentPeriodEnd ?? null}
          onClose={() => setConfirmAction(null)}
          onConfirm={async () => {
            try {
              if (confirmAction === 'extend') {
                await post('/extend', { days: 30 });
                onToast('Extended 30 days.');
              } else {
                await post('/cancel');
                onToast('Subscription canceled.');
              }
              setConfirmAction(null);
              void load();
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'Failed', 'error');
              throw err;
            }
          }}
        />
      )}

      {assignOpen && (
        <AssignPlanDrawer
          plans={plans}
          current={e}
          onClose={() => setAssignOpen(false)}
          onAssign={async (body) => {
            try {
              await post('', body);
              onToast('Plan assigned.');
              setAssignOpen(false);
              void load();
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'Failed', 'error');
            }
          }}
        />
      )}

      {genOpen && (
        <GenerateCodeDrawer
          tenantId={tenantId}
          plans={plans}
          onClose={() => setGenOpen(false)}
          onDone={(code) => {
            setGenOpen(false);
            setGeneratedCode(code);
            void load();
          }}
          onError={(m) => onToast(m, 'error')}
        />
      )}

      {generatedCode && (
        <CodeResultModal
          code={generatedCode}
          onClose={() => setGeneratedCode(null)}
          onCopied={() => onToast('Code copied to clipboard.')}
        />
      )}
    </div>
  );
}

function CodeResultModal({
  code,
  onClose,
  onCopied,
}: {
  code: string;
  onClose: () => void;
  onCopied: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(code)) {
      setCopied(true);
      onCopied();
      setTimeout(() => setCopied(false), 2000);
    }
  };
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden
      />
      <div
        role="dialog"
        aria-modal="true"
        className="relative w-full max-w-sm bg-card border border-border rounded-xl shadow-2xl p-5 space-y-4 animate-in zoom-in-95 duration-150"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-foreground">Activation code</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="text-[11px] text-muted-foreground">
          The code was emailed to the tenant admin. Copy it now — for security it is{' '}
          <span className="font-semibold text-foreground">not shown again</span>.
        </p>
        <div className="flex items-center gap-2">
          <code className="flex-1 select-all text-center text-lg font-mono font-bold tracking-widest bg-muted/40 border border-border rounded-md py-3">
            {code}
          </code>
          <Button size="sm" onClick={copy} className="font-semibold shrink-0">
            {copied ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            <span className="ml-1.5">{copied ? 'Copied' : 'Copy'}</span>
          </Button>
        </div>
        <div className="flex justify-end">
          <Button size="sm" variant="outline" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}

function GenerateCodeDrawer({
  tenantId,
  plans,
  onClose,
  onDone,
  onError,
}: {
  tenantId: number;
  plans: any[];
  onClose: () => void;
  onDone: (code: string) => void;
  onError: (m: string) => void;
}) {
  const [planId, setPlanId] = useState<string>('');
  const [cycle, setCycle] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const gen = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/activation-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenantId,
          planId: planId ? Number(planId) : undefined,
          billingCycle: planId ? cycle : undefined,
          expiresDays: days,
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error?.message || d?.message || 'Failed');
      onDone(d.code);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed');
      setBusy(false);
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
        className="relative h-full w-full max-w-md bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right-[100%] duration-300"
      >
        <div className="p-4 border-b border-border/60 flex items-center justify-between bg-muted/20">
          <h2 className="text-sm font-bold text-foreground">Generate activation code</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4 space-y-3 flex-1">
          <p className="text-[11px] text-muted-foreground">
            A single-use code is created and emailed to the tenant admin. Redeeming it activates the
            tenant{planId ? ' and assigns the chosen plan' : ''}.
          </p>
          <div>
            <label className="text-xs font-semibold mb-1 block">Grant a plan (optional)</label>
            <select
              value={planId}
              onChange={(e) => setPlanId(e.target.value)}
              className="w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
            >
              <option value="">No plan (activate only)</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.code})
                </option>
              ))}
            </select>
          </div>
          {planId && (
            <div>
              <label className="text-xs font-semibold mb-1 block">Billing cycle</label>
              <select
                value={cycle}
                onChange={(e) => setCycle(e.target.value as any)}
                className="w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="MONTHLY">Monthly</option>
                <option value="ANNUAL">Annual</option>
              </select>
            </div>
          )}
          <div>
            <label className="text-xs font-semibold mb-1 block">Expires in (days)</label>
            <input
              type="number"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
            />
          </div>
        </div>
        <div className="border-t border-border/60 bg-muted/20 p-3 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button size="sm" className="font-semibold" disabled={busy} onClick={gen}>
            {busy ? 'Generating…' : 'Generate & email'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function UsageBar({
  label,
  used,
  max,
}: {
  label: string;
  used: number;
  max: number | null | undefined;
}) {
  const pct = max == null || max === 0 ? 0 : Math.min(100, Math.round((used / max) * 100));
  const over = max != null && used >= max;
  return (
    <div className="py-1">
      <div className="flex justify-between text-[11px] mb-0.5">
        <span className="text-muted-foreground">{label}</span>
        <span className={over ? 'text-danger-500 font-semibold' : 'text-foreground'}>
          {used} / {max == null ? '∞' : max}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-muted overflow-hidden">
        <div
          className={`h-full ${over ? 'bg-danger-500' : pct >= 80 ? 'bg-amber-500' : 'bg-primary'}`}
          style={{ width: `${max == null ? 0 : pct}%` }}
        />
      </div>
    </div>
  );
}

function AssignPlanDrawer({
  plans,
  current,
  onClose,
  onAssign,
}: {
  plans: any[];
  current: any;
  onClose: () => void;
  onAssign: (b: any) => void;
}) {
  const [planId, setPlanId] = useState<number>(
    plans.find((p) => p.code === current?.planCode)?.id ?? plans[0]?.id ?? 0,
  );
  const [cycle, setCycle] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [trial, setTrial] = useState(false);
  const [busy, setBusy] = useState(false);
  const sel = plans.find((p) => p.id === planId);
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
          <h2 className="text-sm font-bold text-foreground">Assign / change plan</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4 space-y-3 flex-1 overflow-y-auto">
          <div>
            <label className="text-xs font-semibold mb-1 block">Plan</label>
            <select
              value={planId}
              onChange={(ev) => setPlanId(Number(ev.target.value))}
              className="w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
            >
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.code})
                </option>
              ))}
            </select>
          </div>
          {sel && (
            <div className="text-[11px] text-muted-foreground rounded border border-border/60 bg-muted/20 p-2">
              Limits — users: {sel.maxUsers ?? '∞'} · devices: {sel.maxDevices ?? '∞'} · models:{' '}
              {sel.deviceModelLimit ?? '∞'}
              {sel.trialDays > 0 ? ` · ${sel.trialDays}-day trial available` : ''}
            </div>
          )}
          <div>
            <label className="text-xs font-semibold mb-1 block">Billing cycle</label>
            <select
              value={cycle}
              onChange={(ev) => setCycle(ev.target.value as 'MONTHLY' | 'ANNUAL')}
              className="w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
            >
              <option value="MONTHLY">Monthly</option>
              <option value="ANNUAL">Annual</option>
            </select>
          </div>
          {sel?.trialDays > 0 && (
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={trial}
                onChange={(ev) => setTrial(ev.target.checked)}
              />{' '}
              Start a {sel.trialDays}-day trial
            </label>
          )}
        </div>
        <div className="border-t border-border/60 bg-muted/20 p-3 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            size="sm"
            className="font-semibold"
            disabled={busy || !planId}
            onClick={() => {
              setBusy(true);
              onAssign({ planId, billingCycle: cycle, startTrial: trial });
            }}
          >
            {busy ? 'Assigning…' : 'Assign plan'}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Confirmation side drawer for the destructive-ish subscription actions
 * (extend / cancel). Spells out the consequence before the change is applied.
 */
function SubscriptionConfirmDrawer({
  action,
  planName,
  periodEnd,
  onClose,
  onConfirm,
}: {
  action: 'extend' | 'cancel';
  planName: string | null;
  periodEnd: string | null;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const endDate = periodEnd ? new Date(periodEnd).toLocaleDateString() : null;
  const plan = planName ?? 'this plan';
  const isCancel = action === 'cancel';
  const title = isCancel ? 'Cancel subscription' : 'Extend subscription';
  const confirmLabel = isCancel ? 'Cancel subscription' : 'Extend 30 days';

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
          <h2 className="text-sm font-bold text-foreground">{title}</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4 space-y-3 flex-1">
          {isCancel ? (
            <>
              <p className="text-sm text-foreground">
                Cancel the <span className="font-semibold">{plan}</span> subscription for this
                tenant?
              </p>
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
                The tenant keeps access until the current period ends
                {endDate ? ` (${endDate})` : ''}, after which it expires. No further renewals.
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-foreground">
                Extend the <span className="font-semibold">{plan}</span> subscription by 30 days?
              </p>
              <p className="text-xs text-muted-foreground">
                The current period end{endDate ? ` (${endDate})` : ''} moves forward by 30 days, and
                any expiry/grace is cleared.
              </p>
            </>
          )}
        </div>
        <div className="border-t border-border/60 bg-muted/20 p-3 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            {isCancel ? 'Keep subscription' : 'Cancel'}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={`font-semibold ${isCancel ? 'text-amber-600 border-amber-500/30' : ''}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } catch {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Working…' : confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

function ActionDrawer({
  action,
  name,
  onClose,
  onConfirm,
}: {
  action: string;
  name: string;
  onClose: () => void;
  onConfirm: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const label = action[0].toUpperCase() + action.slice(1);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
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
          <h2 className="text-sm font-bold text-foreground">{label} tenant</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4 space-y-3 flex-1">
          <p className="text-sm">
            {label} <span className="font-semibold">{name}</span>?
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
            {busy ? 'Working…' : `Confirm`}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Domains tab — workspace subdomain + custom domain, managed in side drawers.
// (Moved here from the former standalone /platform/domains page.)
// ---------------------------------------------------------------------------

type CheckState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'ok'; normalized: string }
  | { status: 'bad'; reason: string };

function DomainsTab({
  tenant,
  onToast,
  onReload,
}: {
  tenant: any;
  onToast: (t: string, type?: 'success' | 'error') => void;
  onReload: () => void;
}) {
  const dom = tenant.domain ?? {};
  const [root, setRoot] = useState('');
  const [port, setPort] = useState('');
  const [proto, setProto] = useState('http:');
  const [editAddr, setEditAddr] = useState(false);
  const [editDomain, setEditDomain] = useState(false);

  useEffect(() => {
    setRoot(rootDomainOf(window.location.host));
    setPort(window.location.port ? `:${window.location.port}` : '');
    setProto(window.location.protocol);
  }, []);

  const sub: string | null = dom.subdomain ?? null;
  const url = sub ? `${proto}//${sub}.${root}${port}` : null;
  const customStatus: string = dom.customDomainStatus ?? 'NONE';
  const hasCustom = customStatus !== 'NONE' && !!dom.customDomain;

  return (
    <div className="grid md:grid-cols-2 gap-4">
      <Section title="Workspace address">
        {sub ? (
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-foreground break-all">
              {sub}.{root || '…'}
            </span>
            <button
              title="Copy URL"
              onClick={() => {
                if (url) {
                  void copyText(url);
                  onToast('Workspace URL copied.');
                }
              }}
              className="text-muted-foreground hover:text-foreground"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
            {url && (
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                title="Open workspace"
                className="text-muted-foreground hover:text-foreground"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No workspace address set yet.</p>
        )}
        <Can perm="tenants.manage">
          <div className="pt-3">
            <Button size="sm" variant="outline" onClick={() => setEditAddr(true)}>
              <Pencil className="h-3 w-3 mr-1.5" /> Change address
            </Button>
          </div>
        </Can>
      </Section>

      <Section title="Custom domain">
        {hasCustom ? (
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-foreground break-all">{dom.customDomain}</span>
            <Badge
              variant="outline"
              className={`text-[10px] ${customStatus === 'ACTIVE' ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' : ''}`}
            >
              {customStatus}
            </Badge>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No custom domain. Add one like <span className="font-mono">attendance.acme.com</span>.
          </p>
        )}
        <Can perm="tenants.manage">
          <div className="pt-3">
            <Button size="sm" variant="outline" onClick={() => setEditDomain(true)}>
              <Globe className="h-3 w-3 mr-1.5" />{' '}
              {hasCustom ? 'Manage domain' : 'Add custom domain'}
            </Button>
          </div>
        </Can>
      </Section>

      {editAddr && (
        <SubdomainDrawer
          tenant={{ id: tenant.id, name: tenant.name, subdomain: sub }}
          rootDomain={root}
          onClose={() => setEditAddr(false)}
          onSaved={(msg) => {
            setEditAddr(false);
            onToast(msg);
            onReload();
          }}
          onError={(msg) => onToast(msg, 'error')}
        />
      )}

      {editDomain && (
        <CustomDomainDrawer
          tenant={{
            id: tenant.id,
            name: tenant.name,
            customDomain: dom.customDomain ?? null,
            customDomainStatus: customStatus,
            customDomainToken: dom.customDomainToken ?? null,
          }}
          onClose={() => setEditDomain(false)}
          onChanged={(msg) => {
            onToast(msg);
            onReload();
          }}
          onError={(msg) => onToast(msg, 'error')}
        />
      )}
    </div>
  );
}

function SubdomainDrawer({
  tenant,
  rootDomain,
  onClose,
  onSaved,
  onError,
}: {
  tenant: { id: number; name: string; subdomain: string | null };
  rootDomain: string;
  onClose: () => void;
  onSaved: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [value, setValue] = useState(tenant.subdomain ?? '');
  const [check, setCheck] = useState<CheckState>({ status: 'idle' });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    const v = value.trim();
    if (!v || v === tenant.subdomain) {
      setCheck({ status: 'idle' });
      return;
    }
    setCheck({ status: 'checking' });
    const t = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/tenant-management/subdomain/check?value=${encodeURIComponent(v)}&excludeTenantId=${tenant.id}`,
          { cache: 'no-store' },
        );
        const d = (await res.json()) as {
          available: boolean;
          normalized: string | null;
          reason?: string;
        };
        if (d.available && d.normalized) setCheck({ status: 'ok', normalized: d.normalized });
        else setCheck({ status: 'bad', reason: d.reason || 'Unavailable.' });
      } catch {
        setCheck({ status: 'idle' });
      }
    }, 400);
    return () => clearTimeout(t);
  }, [value, tenant.subdomain, tenant.id]);

  const dirty = !!value.trim() && value.trim() !== tenant.subdomain;
  const canSave = dirty && check.status === 'ok' && !saving;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/tenant-management/${tenant.id}/subdomain`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdomain: value.trim() }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error?.message || 'Failed to update subdomain.');
      onSaved(`${tenant.name} is now at ${d.subdomain}.${rootDomain}.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Failed to update subdomain.');
      setSaving(false);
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
        className="relative h-full w-full max-w-md bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right-[100%] duration-300"
      >
        <div className="p-4 border-b border-border/60 flex items-center justify-between bg-muted/20">
          <h2 className="text-sm font-bold text-foreground">Change workspace address</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4 space-y-3 flex-1">
          <p className="text-[11px] text-muted-foreground">
            {tenant.name} — changing the address updates its workspace URL immediately.
          </p>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-foreground mb-1 block">Subdomain</label>
            <div className="flex items-center rounded-lg border border-border bg-background focus-within:ring-2 focus-within:ring-ring">
              <input
                value={value}
                onChange={(e) => setValue(e.target.value.toLowerCase())}
                placeholder="acme"
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                className="h-10 min-w-0 flex-1 rounded-l-lg bg-transparent px-3 text-sm outline-none"
              />
              <span className="shrink-0 px-3 text-xs text-muted-foreground">.{rootDomain}</span>
            </div>
            <div className="flex min-h-[16px] items-center gap-1 text-[11px]">
              {check.status === 'checking' && (
                <span className="text-muted-foreground">Checking…</span>
              )}
              {check.status === 'ok' && (
                <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <Check className="h-3 w-3" /> Available
                </span>
              )}
              {check.status === 'bad' && (
                <span className="flex items-center gap-1 text-danger-600 dark:text-danger-400">
                  <X className="h-3 w-3" /> {check.reason}
                </span>
              )}
              {check.status === 'idle' && !dirty && (
                <span className="text-muted-foreground">Current address.</span>
              )}
            </div>
          </div>
        </div>
        <div className="border-t border-border/60 bg-muted/20 p-3 flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={!canSave}>
            {saving ? 'Saving…' : 'Save address'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function CustomDomainDrawer({
  tenant,
  onClose,
  onChanged,
  onError,
}: {
  tenant: {
    id: number;
    name: string;
    customDomain: string | null;
    customDomainStatus: string;
    customDomainToken: string | null;
  };
  onClose: () => void;
  onChanged: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [domain, setDomain] = useState(tenant.customDomain ?? '');
  const [status, setStatus] = useState(tenant.customDomainStatus ?? 'NONE');
  const [record, setRecord] = useState<{ name: string; value: string } | null>(
    tenant.customDomain && tenant.customDomainToken
      ? { name: `_techive-verify.${tenant.customDomain}`, value: tenant.customDomainToken }
      : null,
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const call = async (path: string, method: 'POST' | 'DELETE', body?: unknown): Promise<any> => {
    const res = await fetch(`/api/tenant-management/${tenant.id}/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d?.error?.message || 'Request failed.');
    return d;
  };

  const add = async () => {
    setBusy(true);
    try {
      const d = await call('custom-domain', 'POST', { domain: domain.trim() });
      setStatus(d.status);
      setRecord(d.dnsRecord);
      onChanged(`Custom domain ${d.domain} registered — add the DNS record, then verify.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Failed.');
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    try {
      const d = await call('custom-domain/verify', 'POST');
      setStatus(d.status);
      onChanged(
        d.verified ? 'Ownership verified — you can now activate.' : 'DNS record not found yet.',
      );
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Failed.');
    } finally {
      setBusy(false);
    }
  };

  const activate = async () => {
    setBusy(true);
    try {
      await call('custom-domain/activate', 'POST');
      setStatus('ACTIVE');
      onChanged('Custom domain activated.');
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Failed.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await call('custom-domain', 'DELETE');
      onChanged('Custom domain removed.');
      onClose();
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Failed.');
      setBusy(false);
    }
  };

  const hasDomain = status !== 'NONE' && !!tenant.customDomain;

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
          <h2 className="text-sm font-bold text-foreground">Custom domain — {tenant.name}</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 flex-1 overflow-y-auto">
          {!hasDomain ? (
            <div className="space-y-2">
              <label className="text-xs font-semibold text-foreground mb-1 block">Domain</label>
              <input
                value={domain}
                onChange={(e) => setDomain(e.target.value.toLowerCase())}
                placeholder="attendance.acme.com"
                autoCapitalize="none"
                spellCheck={false}
                className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
              <p className="text-[11px] text-muted-foreground">
                A TLS certificate is issued at the edge once the domain is active (ops-managed).
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-sm">
                <span className="font-mono text-foreground break-all">{tenant.customDomain}</span>
                <Badge
                  variant="outline"
                  className={`text-[10px] ${status === 'ACTIVE' ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' : ''}`}
                >
                  {status}
                </Badge>
              </div>

              {record && status !== 'ACTIVE' && (
                <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs">
                  <p className="mb-2 font-medium text-foreground">
                    Add this DNS record to prove ownership:
                  </p>
                  <div className="space-y-1 font-mono text-[11px]">
                    <div>
                      <span className="text-muted-foreground">Type:</span> TXT
                    </div>
                    <div className="break-all">
                      <span className="text-muted-foreground">Name:</span> {record.name}
                    </div>
                    <div className="break-all">
                      <span className="text-muted-foreground">Value:</span> {record.value}
                    </div>
                  </div>
                </div>
              )}

              {status === 'FAILED' && (
                <p className="text-[11px] text-danger-600 dark:text-danger-400">
                  The TXT record wasn&rsquo;t found. DNS can take a while to propagate — try again
                  shortly.
                </p>
              )}
              {status === 'ACTIVE' && (
                <p className="text-[11px] text-emerald-600 dark:text-emerald-400">
                  Live — the workspace is reachable at https://{tenant.customDomain}.
                </p>
              )}
            </div>
          )}
        </div>

        <div className="border-t border-border/60 bg-muted/20 p-3 flex flex-wrap items-center justify-end gap-2">
          {hasDomain && (
            <Button
              size="sm"
              variant="outline"
              className="mr-auto text-danger-600"
              onClick={() => void remove()}
              disabled={busy}
            >
              Remove
            </Button>
          )}
          {!hasDomain && (
            <Button size="sm" onClick={() => void add()} disabled={busy || !domain.trim()}>
              {busy ? 'Saving…' : 'Add domain'}
            </Button>
          )}
          {hasDomain && (status === 'PENDING' || status === 'FAILED') && (
            <Button size="sm" onClick={() => void verify()} disabled={busy}>
              {busy ? 'Checking…' : 'Verify DNS'}
            </Button>
          )}
          {hasDomain && status === 'VERIFIED' && (
            <Button size="sm" onClick={() => void activate()} disabled={busy}>
              {busy ? 'Activating…' : 'Activate'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
