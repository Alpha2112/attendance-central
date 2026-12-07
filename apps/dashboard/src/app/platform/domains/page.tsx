'use client';
/* eslint-disable @typescript-eslint/no-explicit-any */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Globe,
  RefreshCw,
  Search,
  Copy,
  ExternalLink,
  Pencil,
  Check,
  X,
  PauseCircle,
  PlayCircle,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Can } from '@/components/can';
import { rootDomainOf } from '@/lib/host';

interface TenantRow {
  id: number;
  code: string;
  name: string;
  status: string;
  verificationStatus: string;
  subdomain: string | null;
  customDomain: string | null;
  customDomainStatus?: string;
  customDomainToken?: string | null;
}

type CheckState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'ok'; normalized: string }
  | { status: 'bad'; reason: string };

const statusVariant = (s: string): 'success' | 'warning' | 'secondary' => {
  const up = (s || '').toUpperCase();
  if (up === 'ACTIVE' || up === 'VERIFIED') return 'success';
  if (up === 'SUSPENDED' || up === 'REJECTED') return 'warning';
  return 'secondary';
};

export default function DomainManagementPage() {
  const [rows, setRows] = useState<TenantRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [rootDomain, setRootDomain] = useState('');
  const [port, setPort] = useState('');
  const [proto, setProto] = useState('http:');
  const [editing, setEditing] = useState<TenantRow | null>(null);
  const [editingDomain, setEditingDomain] = useState<TenantRow | null>(null);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const notify = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3500);
  };

  useEffect(() => {
    setRootDomain(rootDomainOf(window.location.host));
    setPort(window.location.port ? `:${window.location.port}` : '');
    setProto(window.location.protocol);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: '100' });
      if (search.trim()) qs.set('search', search.trim());
      const res = await fetch(`/api/tenant-management?${qs.toString()}`, { cache: 'no-store' });
      if (!res.ok)
        throw new Error(
          (await res.json().catch(() => ({})))?.error?.message || 'Failed to load tenants.',
        );
      const d = (await res.json()) as { items: TenantRow[]; total: number };
      setRows(d.items);
      setTotal(d.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load tenants.');
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    void load();
  }, [load]);

  const workspaceUrl = (sub: string | null): string | null =>
    sub ? `${proto}//${sub}.${rootDomain}${port}` : null;

  const lifecycle = async (t: TenantRow, action: 'suspend' | 'reactivate') => {
    try {
      const res = await fetch(`/api/tenant-management/${t.id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok)
        throw new Error((await res.json().catch(() => ({})))?.error?.message || 'Action failed.');
      notify(`${t.name} ${action === 'suspend' ? 'suspended' : 'reactivated'}.`);
      void load();
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Action failed.', 'error');
    }
  };

  return (
    <div className="space-y-5 max-w-7xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <Globe className="h-5 w-5 text-indigo-500" />
            Domain Management
          </h1>
          <p className="text-sm text-muted-foreground">
            Tenant workspace addresses on <span className="font-mono">*.{rootDomain || '…'}</span>.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void load()}>
          <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      <div className="relative max-w-sm">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search tenants…"
          className="pl-8"
        />
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="p-3 font-medium">Tenant</th>
                <th className="p-3 font-medium">Workspace URL</th>
                <th className="p-3 font-medium">Status</th>
                <th className="p-3 font-medium">Verification</th>
                <th className="p-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const url = workspaceUrl(t.subdomain);
                return (
                  <tr key={t.id} className="border-b border-border/60 hover:bg-muted/40">
                    <td className="p-3">
                      <div className="font-medium text-foreground">{t.name}</div>
                      <div className="text-[11px] font-mono text-muted-foreground">{t.code}</div>
                    </td>
                    <td className="p-3">
                      {t.subdomain ? (
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-foreground">
                            {t.subdomain}.{rootDomain}
                          </span>
                          <button
                            title="Copy URL"
                            onClick={() => {
                              if (url) {
                                void navigator.clipboard?.writeText(url);
                                notify('Workspace URL copied.');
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
                        <span className="text-[11px] text-muted-foreground">— not set —</span>
                      )}
                      {t.customDomain && (
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                          <span>custom: {t.customDomain}</span>
                          <Badge
                            variant={t.customDomainStatus === 'ACTIVE' ? 'success' : 'secondary'}
                            className="text-[9px]"
                          >
                            {t.customDomainStatus || 'NONE'}
                          </Badge>
                        </div>
                      )}
                    </td>
                    <td className="p-3">
                      <Badge variant={statusVariant(t.status)} className="text-[10px]">
                        {t.status}
                      </Badge>
                    </td>
                    <td className="p-3">
                      <Badge variant={statusVariant(t.verificationStatus)} className="text-[10px]">
                        {t.verificationStatus}
                      </Badge>
                    </td>
                    <td className="p-3">
                      <div className="flex items-center justify-end gap-1.5">
                        <Can perm="tenants.manage">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-[11px]"
                            onClick={() => setEditing(t)}
                          >
                            <Pencil className="h-3 w-3 mr-1" /> Address
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-[11px]"
                            onClick={() => setEditingDomain(t)}
                          >
                            <Globe className="h-3 w-3 mr-1" /> Domain
                          </Button>
                        </Can>
                        <Can perm="tenants.suspend">
                          {t.status === 'SUSPENDED' ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-[11px] text-emerald-600"
                              onClick={() => lifecycle(t, 'reactivate')}
                            >
                              <PlayCircle className="h-3 w-3 mr-1" /> Reactivate
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-[11px] text-amber-600"
                              onClick={() => lifecycle(t, 'suspend')}
                            >
                              <PauseCircle className="h-3 w-3 mr-1" /> Suspend
                            </Button>
                          )}
                        </Can>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!loading && rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-sm text-muted-foreground">
                    No tenants found.
                  </td>
                </tr>
              )}
              {loading && rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-sm text-muted-foreground">
                    Loading…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">
        {total} tenant{total === 1 ? '' : 's'}. Custom domains (e.g. attendance.acme.com) are coming
        soon.
      </p>

      {editing && (
        <EditSubdomainModal
          tenant={editing}
          rootDomain={rootDomain}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            notify(msg);
            void load();
          }}
          onError={(msg) => notify(msg, 'error')}
        />
      )}

      {editingDomain && (
        <CustomDomainModal
          tenant={editingDomain}
          onClose={() => setEditingDomain(null)}
          onChanged={(msg) => {
            notify(msg);
            void load();
          }}
          onError={(msg) => notify(msg, 'error')}
        />
      )}

      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm shadow-lg ${
            toast.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4" />
          ) : (
            <AlertCircle className="h-4 w-4" />
          )}
          {toast.text}
        </div>
      )}
    </div>
  );
}

function EditSubdomainModal({
  tenant,
  rootDomain,
  onClose,
  onSaved,
  onError,
}: {
  tenant: TenantRow;
  rootDomain: string;
  onClose: () => void;
  onSaved: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [value, setValue] = useState(tenant.subdomain ?? '');
  const [check, setCheck] = useState<CheckState>({ status: 'idle' });
  const [saving, setSaving] = useState(false);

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

  const dirty = value.trim() && value.trim() !== tenant.subdomain;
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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-foreground">Change workspace address</h2>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {tenant.name} — changing the address updates its workspace URL immediately.
        </p>

        <div className="mt-4 space-y-1">
          <label className="text-xs font-medium text-muted-foreground">Subdomain</label>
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
              <span className="flex items-center gap-1 text-rose-600 dark:text-rose-400">
                <X className="h-3 w-3" /> {check.reason}
              </span>
            )}
            {check.status === 'idle' && !dirty && (
              <span className="text-muted-foreground">Current address.</span>
            )}
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={onClose}>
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

function CustomDomainModal({
  tenant,
  onClose,
  onChanged,
  onError,
}: {
  tenant: TenantRow;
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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-border bg-card p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-foreground">Custom domain — {tenant.name}</h2>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        {!hasDomain ? (
          <div className="mt-4 space-y-2">
            <label className="text-xs font-medium text-muted-foreground">Domain</label>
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
          <div className="mt-4 space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <span className="font-mono text-foreground">{tenant.customDomain}</span>
              <Badge
                variant={status === 'ACTIVE' ? 'success' : 'secondary'}
                className="text-[10px]"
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
              <p className="text-[11px] text-rose-600 dark:text-rose-400">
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

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          {hasDomain && (
            <Button
              size="sm"
              variant="outline"
              className="mr-auto text-rose-600"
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
