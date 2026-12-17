'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ScrollText, RefreshCw, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';

interface AuditItem {
  id: number;
  actorName: string | null;
  actorId: string;
  actorRole: string | null;
  action: string;
  module: string | null;
  description: string | null;
  resourceType: string | null;
  resourceId: string | null;
  ipAddress: string | null;
  status: string;
  createdAt: string | null;
}
interface AuditResult {
  items: AuditItem[];
  total: number;
  page: number;
  pageSize: number;
}
interface Facets {
  actions: string[];
  modules: string[];
  roles: string[];
}

const statusVariant = (s: string): 'success' | 'warning' | 'secondary' => {
  const up = (s || '').toUpperCase();
  if (up === 'SUCCESS') return 'success';
  if (up === 'FAILED' || up === 'UNAUTHORIZED') return 'warning';
  return 'secondary';
};

export default function PlatformAuditPage() {
  const [data, setData] = useState<AuditResult | null>(null);
  const [facets, setFacets] = useState<Facets>({ actions: [], modules: [], roles: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [action, setAction] = useState('');
  const [module, setModule] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (action) qs.set('action', action);
      if (module) qs.set('module', module);
      if (status) qs.set('status', status);
      qs.set('page', String(page));
      qs.set('pageSize', '25');
      const res = await fetch(`/api/platform/audit?${qs.toString()}`, { cache: 'no-store' });
      if (!res.ok)
        throw new Error(
          (await res.json().catch(() => ({})))?.error?.message || 'Failed to load audit log.',
        );
      setData(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load audit log.');
    } finally {
      setLoading(false);
    }
  }, [search, action, module, status, page]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/platform/audit/facets', { cache: 'no-store' });
        if (res.ok) setFacets(await res.json());
      } catch {
        /* ignore */
      }
    })();
  }, []);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const selCls =
    'h-9 rounded-md border border-border bg-card px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring';

  return (
    <div className="space-y-5 max-w-7xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <ScrollText className="h-5 w-5 text-sky-500" />
            Platform Audit Log
          </h1>
          <p className="text-sm text-muted-foreground">
            Cross-tenant trail of every audited action across the platform.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void load()}>
          <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* Filters in one row */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setPage(1);
                void load();
              }
            }}
            placeholder="Search actor name or id…"
            className="pl-8"
          />
        </div>
        <select
          className={selCls}
          value={action}
          onChange={(e) => {
            setPage(1);
            setAction(e.target.value);
          }}
        >
          <option value="">All actions</option>
          {facets.actions.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <select
          className={selCls}
          value={module}
          onChange={(e) => {
            setPage(1);
            setModule(e.target.value);
          }}
        >
          <option value="">All modules</option>
          {facets.modules.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <select
          className={selCls}
          value={status}
          onChange={(e) => {
            setPage(1);
            setStatus(e.target.value);
          }}
        >
          <option value="">Any status</option>
          <option value="SUCCESS">SUCCESS</option>
          <option value="FAILED">FAILED</option>
          <option value="UNAUTHORIZED">UNAUTHORIZED</option>
          <option value="WARNING">WARNING</option>
        </select>
      </div>

      {error && (
        <div className="rounded-lg border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm text-danger-600 dark:text-danger-400">
          {error}
        </div>
      )}

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="p-3 font-medium">When</th>
                <th className="p-3 font-medium">Actor</th>
                <th className="p-3 font-medium">Action</th>
                <th className="p-3 font-medium">Module</th>
                <th className="p-3 font-medium">Resource</th>
                <th className="p-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((it) => (
                <tr key={it.id} className="border-b border-border/60 hover:bg-muted/40">
                  <td className="p-3 whitespace-nowrap text-xs text-muted-foreground">
                    {it.createdAt ? new Date(it.createdAt).toLocaleString() : '—'}
                  </td>
                  <td className="p-3">
                    <div className="font-medium text-foreground">{it.actorName || it.actorId}</div>
                    {it.actorRole && (
                      <div className="text-[11px] text-muted-foreground">{it.actorRole}</div>
                    )}
                  </td>
                  <td className="p-3">
                    <span className="font-mono text-xs text-foreground">{it.action}</span>
                    {it.description && (
                      <div
                        className="text-[11px] text-muted-foreground max-w-xs truncate"
                        title={it.description}
                      >
                        {it.description}
                      </div>
                    )}
                  </td>
                  <td className="p-3 text-xs text-muted-foreground">{it.module || '—'}</td>
                  <td className="p-3 text-xs text-muted-foreground">
                    {it.resourceType && it.resourceType !== '-'
                      ? `${it.resourceType}${it.resourceId && it.resourceId !== '-' ? ` #${it.resourceId}` : ''}`
                      : '—'}
                  </td>
                  <td className="p-3">
                    <Badge variant={statusVariant(it.status)} className="text-[10px]">
                      {it.status}
                    </Badge>
                  </td>
                </tr>
              ))}
              {data && data.items.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-sm text-muted-foreground">
                    No audit entries match these filters.
                  </td>
                </tr>
              )}
              {!data && loading && (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-sm text-muted-foreground">
                    Loading…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {data && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            {data.total.toLocaleString()} entr{data.total === 1 ? 'y' : 'ies'} · page {data.page} of{' '}
            {totalPages}
          </span>
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="outline"
              className="h-8"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-8"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
