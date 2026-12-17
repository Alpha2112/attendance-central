'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  RotateCcw,
  RefreshCw,
  Search,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock,
  Send,
  ListChecks,
  Eye,
  X,
  Download,
  PackageCheck,
  Plus,
  Zap,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Can } from '@/components/can';
import {
  AdminOverrideNotice,
  FeatureLock,
  RestrictionNotice,
  restrictionFromError,
  useFeatureAccess,
} from '@/components/feature-gate';
import { WebhookDeliveryBanner } from '@/components/webhook-delivery-banner';
import { useEntitlements } from '@/lib/entitlements';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

// ----------------------------- Types -----------------------------

type DeliveryStatus = 'DELIVERED' | 'FAILED' | 'RETRYING' | 'PENDING';

interface DeliveryStats {
  totalEvents: number;
  delivered: number;
  failed: number;
  pending: number;
  retrying: number;
  neverDelivered: number;
  manuallyRecovered: number;
}
interface DeliveryRecord {
  eventId: string;
  integrationId: number;
  receiverName: string;
  receiverUrl: string;
  receiverStatus: string;
  status: DeliveryStatus;
  manuallyRecovered: boolean;
  attemptCount: number;
  lastAttemptAt: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastTrigger: string;
  employeeId: string | null;
  employeeName: string | null;
  department: string | null;
  deviceCode: string | null;
  vendor: string | null;
  punchType: string | null;
  punchTime: string | null;
}
interface Receiver {
  id: number;
  name: string;
  endpointUrl: string;
  status: string;
  setupStatus?: string;
}
interface AttemptDetail {
  id: number;
  integrationId: number;
  receiverName: string | null;
  attemptNumber: number;
  status: string;
  triggerSource: string;
  actor: string | null;
  httpStatusCode: number | null;
  latencyMs: number | null;
  responseExcerpt: string | null;
  errorMessage: string | null;
  createdAt: string;
}
interface DeliveryDetail {
  eventId: string;
  outboxStatus: string | null;
  payload: unknown;
  punch: {
    employeeId: string | null;
    employeeName: string | null;
    department: string | null;
    deviceCode: string | null;
    vendor: string | null;
    punchType: string | null;
    punchTime: string | null;
  } | null;
  attempts: AttemptDetail[];
}
interface RedeliverResult {
  summary: { total: number; delivered: number; failed: number };
  durationMs: number;
  results: { eventId: string; success: boolean; statusCode?: number | null; message: string }[];
}

const rowKey = (r: DeliveryRecord) => `${r.eventId}::${r.integrationId}`;
const PAGE = 50;

function toCsv(headers: string[], rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
}
function downloadCsv(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ----------------------------- Component -----------------------------

export default function RecoveryPage() {
  // Viewing delivery history is always available (lock, don't hide). Resending
  // needs Punch Log Recovery AND live webhook delivery (the server enforces both);
  // a platform admin may proceed, audited as an override.
  const recoveryAccess = useFeatureAccess('punch_log_recovery');
  const webhookAccess = useFeatureAccess('webhooks');
  const { refresh: refreshEntitlements } = useEntitlements();
  const resendLocked = recoveryAccess.restricted || webhookAccess.restricted;
  const resendLockReason = recoveryAccess.reason || webhookAccess.reason;
  const [stats, setStats] = useState<DeliveryStats | null>(null);
  const [items, setItems] = useState<DeliveryRecord[]>([]);
  const [total, setTotal] = useState(0);
  // Keyset pagination cursor (DB-1): id to fetch the next (older) page, null = no more.
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [receivers, setReceivers] = useState<Receiver[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Filters
  const [status, setStatus] = useState('failed');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [integrationId, setIntegrationId] = useState('');
  const [method, setMethod] = useState('ALL');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  // Selection + resend
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resending, setResending] = useState(false);
  const [result, setResult] = useState<RedeliverResult | null>(null);

  // Detail drawer
  const [detail, setDetail] = useState<DeliveryDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // New-receiver drawer
  const [newRecvOpen, setNewRecvOpen] = useState(false);
  const [nrName, setNrName] = useState('');
  const [nrUrl, setNrUrl] = useState('');
  const [nrAuth, setNrAuth] = useState('HMAC_SHA256');
  const [nrSaving, setNrSaving] = useState(false);
  const [nrError, setNrError] = useState<string | null>(null);
  // Pre-save signed test dispatch for the new-receiver drawer.
  const [nrReachTesting, setNrReachTesting] = useState(false);
  const [nrReach, setNrReach] = useState<{
    success: boolean;
    reachable: boolean;
    httpStatus: number | null;
    latencyMs: number;
    error: string | null;
    signature: string | null;
    provisional: boolean;
  } | null>(null);

  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const notify = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4000);
  };

  // Deep link from /punches ("Resend webhook"): /recovery?search=<fingerprint>
  // opens that punch's delivery across every status. Read once on mount.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('search');
    if (q) {
      setSearch(q);
      setStatus('all');
    }
  }, []);

  // Debounce search
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);

  const buildParams = useCallback(
    (cursor?: number | null) => {
      const p = new URLSearchParams();
      if (status !== 'all') p.set('status', status);
      if (debouncedSearch) p.set('search', debouncedSearch);
      if (integrationId) p.set('integrationId', integrationId);
      if (method !== 'ALL') p.set('method', method);
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      p.set('limit', String(PAGE));
      // Keyset: only the "load more" (append) path passes a cursor; the first page
      // sends none and the server returns the newest records + the next cursor.
      if (cursor != null) p.set('cursorId', String(cursor));
      return p.toString();
    },
    [status, debouncedSearch, integrationId, method, from, to],
  );

  const fetchStats = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (from) qs.set('from', from);
      if (to) qs.set('to', to);
      const res = await fetch(`/api/recovery/stats?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) setStats(await res.json());
    } catch {
      /* non-fatal */
    }
  }, [from, to]);

  const fetchList = useCallback(
    async (append = false) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        const cursor = append ? nextCursor : null;
        const res = await fetch(`/api/recovery/deliveries?${buildParams(cursor)}`, {
          cache: 'no-store',
        });
        if (res.ok) {
          const data = (await res.json()) as {
            items: DeliveryRecord[];
            total: number;
            nextCursor?: { id: number } | null;
          };
          setItems((prev) => (append ? [...prev, ...data.items] : data.items));
          setTotal(data.total);
          setNextCursor(data.nextCursor?.id ?? null);
        }
      } catch {
        notify('Could not load deliveries.', 'error');
      } finally {
        if (append) setLoadingMore(false);
        else setLoading(false);
      }
    },
    [buildParams, nextCursor],
  );

  const fetchReceivers = useCallback(async () => {
    try {
      const res = await fetch('/api/integrations', { cache: 'no-store' });
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list)) setReceivers(list);
      }
    } catch {
      /* non-fatal */
    }
  }, []);

  useEffect(() => {
    void fetchReceivers();
  }, [fetchReceivers]);

  // Re-fetch list + stats when filters change (reset selection).
  useEffect(() => {
    setSelected(new Set());
    void fetchStats();
    void fetchList(false);
  }, [status, debouncedSearch, integrationId, method, from, to]);

  const refreshAll = async () => {
    setRefreshing(true);
    await Promise.all([fetchStats(), fetchList(false)]);
    setRefreshing(false);
  };

  // -------- Selection --------
  const toggleRow = (key: string) =>
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  const allSelected = items.length > 0 && items.every((r) => selected.has(rowKey(r)));
  const toggleAll = () =>
    setSelected((prev) => (prev.size >= items.length ? new Set() : new Set(items.map(rowKey))));

  const selectedEventIds = useMemo(() => {
    const ids = new Set<string>();
    for (const r of items) if (selected.has(rowKey(r))) ids.add(r.eventId);
    return [...ids];
  }, [items, selected]);

  const targetReceiver = receivers.find((x) => String(x.id) === target) || null;

  // -------- Resend --------
  const openConfirm = () => {
    if (selectedEventIds.length === 0) return notify('Select at least one punch.', 'error');
    if (!target) return notify('Choose a receiver to resend to.', 'error');
    setResult(null);
    setConfirmOpen(true);
  };

  const runResend = async () => {
    setResending(true);
    try {
      const res = await fetch('/api/recovery/redeliver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventIds: selectedEventIds, integrationId: Number(target) }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (restrictionFromError(data)) void refreshEntitlements();
        notify(data?.error?.message || data?.message || 'Resend failed', 'error');
        return;
      }
      setResult(data as RedeliverResult);
      setSelected(new Set());
      await Promise.all([fetchStats(), fetchList(false)]);
    } catch {
      notify('Could not reach the recovery API.', 'error');
    } finally {
      setResending(false);
    }
  };

  const resendOne = async (r: DeliveryRecord) => {
    try {
      const res = await fetch('/api/recovery/redeliver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventIds: [r.eventId], integrationId: r.integrationId }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (restrictionFromError(body)) void refreshEntitlements();
        notify(body?.error?.message || body?.message || 'Resend failed', 'error');
      } else {
        const data = body as RedeliverResult;
        if (data.summary?.delivered === 1) notify(`Resent to ${r.receiverName} ✓`);
        else notify(data.results?.[0]?.message || 'Resend failed', 'error');
      }
      await Promise.all([fetchStats(), fetchList(false)]);
    } catch {
      notify('Could not reach the recovery API.', 'error');
    }
  };

  // -------- Detail --------
  const openDetail = async (eventId: string) => {
    setDetailLoading(true);
    setDetail(null);
    try {
      const res = await fetch(`/api/recovery/deliveries/${encodeURIComponent(eventId)}`, {
        cache: 'no-store',
      });
      if (res.ok) setDetail(await res.json());
      else notify('Could not load delivery detail.', 'error');
    } catch {
      notify('Could not load delivery detail.', 'error');
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    const open = detail !== null || detailLoading || confirmOpen || newRecvOpen;
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setDetail(null);
      setDetailLoading(false);
      if (!resending) setConfirmOpen(false);
      if (!nrSaving) setNewRecvOpen(false);
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [detail, detailLoading, confirmOpen, resending, newRecvOpen, nrSaving]);

  const resetFilters = () => {
    setStatus('failed');
    setSearch('');
    setIntegrationId('');
    setMethod('ALL');
    setFrom('');
    setTo('');
  };

  const downloadFailed = () => {
    const failed = result?.results.filter((r) => !r.success) ?? [];
    downloadCsv(
      'recovery-failed.csv',
      toCsv(
        ['eventId', 'statusCode', 'message'],
        failed.map((r) => [r.eventId, r.statusCode ?? '', r.message]),
      ),
    );
  };

  // Retry only the failed events of the last resend, to the same receiver.
  const retryFailed = async () => {
    if (!result || !target) return;
    const failedIds = result.results.filter((r) => !r.success).map((r) => r.eventId);
    if (failedIds.length === 0) return;
    setResending(true);
    try {
      const res = await fetch('/api/recovery/redeliver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventIds: failedIds, integrationId: Number(target) }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (restrictionFromError(data)) void refreshEntitlements();
        notify(data?.error?.message || data?.message || 'Retry failed', 'error');
        return;
      }
      setResult(data as RedeliverResult);
      await Promise.all([fetchStats(), fetchList(false)]);
    } catch {
      notify('Could not reach the recovery API.', 'error');
    } finally {
      setResending(false);
    }
  };

  // Signed test dispatch to the typed endpoint before creating the receiver.
  const testReachability = async () => {
    const url = nrUrl.trim();
    if (!/^https?:\/\/.+/i.test(url)) {
      setNrReach({
        success: false,
        reachable: false,
        httpStatus: null,
        latencyMs: 0,
        error: 'Enter a valid http(s) URL first.',
        signature: null,
        provisional: false,
      });
      return;
    }
    setNrReachTesting(true);
    setNrReach(null);
    try {
      const res = await fetch('/api/integrations/test-reachability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpointUrl: url, authType: nrAuth }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        reachable?: boolean;
        httpStatus?: number | null;
        latencyMs?: number;
        error?: string | null;
        signature?: string | null;
        provisional?: boolean;
      };
      setNrReach({
        success: Boolean(data.success),
        reachable: Boolean(data.reachable),
        httpStatus: data.httpStatus ?? null,
        latencyMs: Number(data.latencyMs ?? 0),
        error: data.error ?? null,
        signature: data.signature ?? null,
        provisional: Boolean(data.provisional),
      });
    } catch (err) {
      setNrReach({
        success: false,
        reachable: false,
        httpStatus: null,
        latencyMs: 0,
        error: err instanceof Error ? err.message : 'Test dispatch failed',
        signature: null,
        provisional: false,
      });
    } finally {
      setNrReachTesting(false);
    }
  };

  // Create a new webhook receiver inline (reuses the Integrations create API).
  const createReceiver = async () => {
    setNrError(null);
    if (!nrName.trim()) {
      setNrError('Give the receiver a name.');
      return;
    }
    if (!/^https?:\/\/.+/i.test(nrUrl.trim())) {
      setNrError('Endpoint URL must be a valid http(s) URL.');
      return;
    }
    setNrSaving(true);
    try {
      const res = await fetch('/api/integrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: nrName.trim(),
          endpointUrl: nrUrl.trim(),
          authType: nrAuth,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setNrError(data?.error?.message || data?.message || 'Failed to create receiver');
        return;
      }
      // New receivers start paused (server-enforced). Verify with a signed test
      // delivery and only then go live, so nothing is delivered unverified.
      let live = false;
      let testNote = '';
      if (data?.id) {
        try {
          const t = await fetch(`/api/integrations/${data.id}/test`, { method: 'POST' });
          const tj = await t.json().catch(() => ({}));
          if (t.ok && tj?.success) {
            const a = await fetch(`/api/integrations/${data.id}/setup`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ to: 'ACTIVE' }),
            });
            live = a.ok;
          } else {
            testNote = tj?.httpStatus
              ? ` (test delivery got HTTP ${tj.httpStatus})`
              : tj?.error
                ? ` (${tj.error})`
                : '';
          }
        } catch {
          /* stays paused; reported below */
        }
      }
      await fetchReceivers();
      if (data?.id) setTarget(String(data.id));
      setNewRecvOpen(false);
      setNrName('');
      setNrUrl('');
      setNrAuth('HMAC_SHA256');
      setNrReach(null);
      if (live) {
        notify(`Receiver “${nrName.trim()}” verified, live and selected`);
      } else {
        notify(
          `Receiver “${nrName.trim()}” created but NOT live yet${testNote}: it didn't accept a signed test delivery. Register its key on the receiver, then use Test connection on the integration page.`,
          'error',
        );
      }
    } catch {
      setNrError('Could not reach the integrations API.');
    } finally {
      setNrSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div
          className={`fixed top-5 right-5 z-[60] px-4 py-3 rounded-lg shadow-2xl backdrop-blur-md flex items-center gap-2.5 text-xs font-medium border ${
            toast.type === 'success'
              ? 'bg-emerald-950/90 border-emerald-500/50 text-emerald-200'
              : 'bg-danger-950/90 border-danger-500/50 text-danger-200'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-danger-400 shrink-0" />
          )}
          {toast.text}
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <RotateCcw className="h-6 w-6 text-primary" />
            Punch Log Recovery
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Monitor webhook delivery of every punch, and manually resend failed or undelivered
            punches to a receiver — safely and idempotently. Automatic delivery is untouched.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={refreshAll} disabled={refreshing}>
          <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
        </Button>
      </div>

      {/* Plan state: history stays viewable; resending is locked when not entitled. */}
      {recoveryAccess.override && recoveryAccess.blockedBy && (
        <AdminOverrideNotice feature="punch_log_recovery" reason={recoveryAccess.blockedBy} />
      )}
      {recoveryAccess.restricted && recoveryAccess.blockedBy && (
        <RestrictionNotice
          kind={recoveryAccess.blockedBy}
          feature="punch_log_recovery"
          message={
            recoveryAccess.blockedBy === 'expired'
              ? 'Your subscription has expired. Delivery history stays available to view; renew to resend punches.'
              : 'Delivery history stays available to view. Resending punches needs Punch Log Recovery — upgrade your plan to use it.'
          }
        />
      )}
      <WebhookDeliveryBanner />

      {/* Stats — click a tile to filter the table by that status */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        <Tile
          label="Total events"
          value={stats?.totalEvents}
          tone="neutral"
          icon={ListChecks}
          active={status === 'all'}
          onClick={() => setStatus('all')}
        />
        <Tile
          label="Delivered"
          value={stats?.delivered}
          tone="good"
          icon={CheckCircle2}
          active={status === 'delivered'}
          onClick={() => setStatus('delivered')}
        />
        <Tile
          label="Failed"
          value={stats?.failed}
          tone="bad"
          icon={XCircle}
          active={status === 'failed'}
          onClick={() => setStatus('failed')}
        />
        <Tile
          label="Pending"
          value={stats?.pending}
          tone="neutral"
          icon={Clock}
          active={status === 'pending'}
          onClick={() => setStatus('pending')}
        />
        <Tile
          label="Retrying"
          value={stats?.retrying}
          tone="warn"
          icon={RefreshCw}
          active={status === 'retrying'}
          onClick={() => setStatus('retrying')}
        />
        <Tile
          label="Never delivered"
          value={stats?.neverDelivered}
          tone="bad"
          icon={AlertTriangle}
          active={status === 'neverdelivered'}
          onClick={() => setStatus('neverdelivered')}
        />
        <Tile label="Recovered" value={stats?.manuallyRecovered} tone="good" icon={PackageCheck} />
      </div>

      {/* Filters */}
      <Card className="border-border bg-card">
        <CardContent className="p-3.5 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 flex-1 min-w-[200px]">
              <Search className="h-4 w-4 text-muted-foreground shrink-0" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search employee, device, event id, receiver…"
                className="h-8 text-xs"
              />
            </div>
            <Seg
              label="Status"
              value={status}
              onChange={setStatus}
              options={[
                ['all', 'All'],
                ['failed', 'Failed'],
                ['neverdelivered', 'Never delivered'],
                ['retrying', 'Retrying'],
                ['pending', 'Pending'],
                ['delivered', 'Delivered'],
              ]}
            />
            <Seg
              label="Method"
              value={method}
              onChange={setMethod}
              options={[
                ['ALL', 'All'],
                ['AUTOMATIC', 'Auto'],
                ['MANUAL', 'Manual'],
              ]}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={integrationId}
              onChange={(e) => setIntegrationId(e.target.value)}
              className="h-8 px-2 rounded-md border border-input bg-background text-xs min-w-[180px]"
            >
              <option value="">All receivers</option>
              {receivers.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.status})
                </option>
              ))}
            </select>
            <label className="text-[11px] text-muted-foreground">From</label>
            <input
              type="date"
              value={from}
              max={to || undefined}
              onChange={(e) => setFrom(e.target.value)}
              className="h-8 px-2 rounded-md border border-input bg-background text-xs"
            />
            <label className="text-[11px] text-muted-foreground">To</label>
            <input
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => setTo(e.target.value)}
              className="h-8 px-2 rounded-md border border-input bg-background text-xs"
            />
            <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={resetFilters}>
              Reset
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Bulk toolbar */}
      {selected.size > 0 && (
        <Can perm="deliveries.recover">
          <div className="flex flex-wrap items-center gap-3 p-3 rounded-lg border border-primary/30 bg-primary/5">
            <span className="text-xs font-semibold text-foreground">
              {selectedEventIds.length} punch(es) selected
            </span>
            <span className="text-[11px] text-muted-foreground">Resend to:</span>
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className="h-8 px-2 rounded-md border border-input bg-background text-xs min-w-[200px]"
            >
              <option value="">— Choose a receiver —</option>
              {receivers
                .filter((r) => String(r.setupStatus ?? '').toUpperCase() !== 'REVOKED')
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} — {r.endpointUrl}
                  </option>
                ))}
            </select>
            <Can perm="integrations.create">
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => {
                  setNrError(null);
                  setNewRecvOpen(true);
                }}
              >
                <Plus className="h-3.5 w-3.5 mr-1" /> New
              </Button>
            </Can>
            <Button
              size="sm"
              className="h-8 text-xs"
              disabled={!target || resendLocked}
              title={resendLocked ? resendLockReason : undefined}
              onClick={openConfirm}
            >
              <Send className="h-3.5 w-3.5 mr-1.5" /> Resend selected
            </Button>
            <FeatureLock feature="punch_log_recovery" />
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              onClick={() => setSelected(new Set())}
            >
              Clear
            </Button>
          </div>
        </Can>
      )}

      {/* Table */}
      <Card className="border-border bg-card">
        <CardContent className="p-0">
          <div className="flex items-center justify-between p-3 border-b border-border">
            <div className="text-xs text-muted-foreground">
              {loading ? 'Loading…' : `${items.length} of ${total} delivery record(s)`}
            </div>
          </div>
          <div className="max-h-[56vh] overflow-auto">
            <Table>
              <TableHeader className="sticky top-0 bg-card z-10">
                <TableRow>
                  <TableHead className="w-8">
                    <input type="checkbox" checked={allSelected} onChange={toggleAll} />
                  </TableHead>
                  <TableHead className="text-xs">Employee</TableHead>
                  <TableHead className="text-xs">Punch</TableHead>
                  <TableHead className="text-xs">Receiver</TableHead>
                  <TableHead className="text-xs">Status</TableHead>
                  <TableHead className="text-xs text-right">Attempts</TableHead>
                  <TableHead className="text-xs">Last attempt</TableHead>
                  <TableHead className="text-xs">Result</TableHead>
                  <TableHead className="text-xs text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  Array.from({ length: 8 }).map((_, i) => (
                    <TableRow key={`sk-${i}`}>
                      <TableCell>
                        <div className="h-3.5 w-3.5 rounded bg-muted animate-pulse" />
                      </TableCell>
                      {Array.from({ length: 8 }).map((__, j) => (
                        <TableCell key={j}>
                          <div
                            className="h-3 rounded bg-muted animate-pulse"
                            style={{ width: `${55 + ((i * 7 + j * 11) % 40)}%` }}
                          />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="h-40 text-center">
                      <div className="max-w-md mx-auto space-y-2">
                        <PackageCheck className="h-10 w-10 mx-auto text-emerald-500/50" />
                        <div className="font-semibold text-foreground text-sm">
                          Nothing to recover
                        </div>
                        <div className="text-xs text-muted-foreground">
                          No delivery records match these filters. If you&apos;re on{' '}
                          <strong>Failed</strong>, that means every punch reached its receiver.
                        </div>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : (
                  items.map((r) => {
                    const key = rowKey(r);
                    return (
                      <TableRow key={key} className="align-top hover:bg-muted/20">
                        <TableCell>
                          <input
                            type="checkbox"
                            checked={selected.has(key)}
                            onChange={() => toggleRow(key)}
                          />
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="font-medium text-foreground">
                            {r.employeeName || r.employeeId || '—'}
                          </div>
                          <div className="font-mono text-[10px] text-muted-foreground">
                            {r.employeeId}
                            {r.department ? ` · ${r.department}` : ''}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="flex items-center gap-1.5">
                            <Badge variant="outline" className="text-[10px] font-mono">
                              {r.punchType || '—'}
                            </Badge>
                            <span className="text-muted-foreground">{r.deviceCode}</span>
                          </div>
                          <div className="text-[10px] text-muted-foreground font-mono">
                            {r.punchTime ? new Date(r.punchTime).toLocaleString() : ''}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="font-medium text-foreground">{r.receiverName}</div>
                          <div className="text-[10px] text-muted-foreground font-mono truncate max-w-[160px]">
                            {r.receiverUrl}
                          </div>
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={r.status} manual={r.manuallyRecovered} />
                        </TableCell>
                        <TableCell className="text-xs text-right font-mono">
                          {r.attemptCount}
                        </TableCell>
                        <TableCell className="text-[11px] text-muted-foreground">
                          {r.lastAttemptAt ? new Date(r.lastAttemptAt).toLocaleString() : '—'}
                        </TableCell>
                        <TableCell className="text-xs">
                          {r.lastHttpStatus ? (
                            <span
                              className={
                                r.lastHttpStatus >= 200 && r.lastHttpStatus < 300
                                  ? 'text-emerald-600 dark:text-emerald-400 font-mono'
                                  : 'text-danger-600 dark:text-danger-400 font-mono'
                              }
                              title={r.lastError || undefined}
                            >
                              HTTP {r.lastHttpStatus}
                            </span>
                          ) : (
                            <span
                              className="text-danger-600 dark:text-danger-400 font-mono text-[11px]"
                              title={r.lastError || undefined}
                            >
                              {r.lastError ? 'network' : '—'}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              onClick={() => openDetail(r.eventId)}
                              title="Inspect delivery history"
                              className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                            {r.status !== 'DELIVERED' && (
                              <Can perm="deliveries.recover">
                                <button
                                  onClick={() => resendOne(r)}
                                  disabled={resendLocked}
                                  title={
                                    resendLocked ? resendLockReason : `Resend to ${r.receiverName}`
                                  }
                                  className="p-1.5 rounded-md text-primary hover:bg-primary/10 disabled:opacity-40 disabled:pointer-events-none"
                                >
                                  <Send className="h-3.5 w-3.5" />
                                </button>
                              </Can>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
          {!loading && nextCursor != null && (
            <div className="flex items-center justify-center p-3 border-t border-border">
              <Button
                variant="outline"
                size="sm"
                className="text-xs"
                disabled={loadingMore}
                onClick={() => fetchList(true)}
              >
                {loadingMore ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 mr-1.5 animate-spin" /> Loading…
                  </>
                ) : (
                  <>Load more ({total - items.length} more)</>
                )}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Confirm / Results drawer */}
      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="absolute inset-0 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
            onClick={() => !resending && setConfirmOpen(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm resend"
            className="relative h-full w-full max-w-lg bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right-[100%] duration-300 ease-out"
          >
            <div className="p-4 border-b border-border/60 flex items-center justify-between bg-muted/20 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-primary/10 text-primary border border-primary/20">
                  <Send className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-foreground">
                    {result ? 'Resend results' : 'Confirm manual resend'}
                  </h2>
                  <p className="text-[11px] text-muted-foreground">
                    {result
                      ? `${result.summary.delivered} delivered · ${result.summary.failed} failed · ${result.durationMs}ms`
                      : 'Idempotent — the receiver dedupes on the event fingerprint.'}
                  </p>
                </div>
              </div>
              <button
                onClick={() => !resending && setConfirmOpen(false)}
                aria-label="Close"
                className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {!result ? (
                <>
                  <div className="rounded-lg border border-border bg-muted/20 p-3 text-xs space-y-1.5">
                    <div>
                      Resending{' '}
                      <span className="font-semibold text-foreground">
                        {selectedEventIds.length}
                      </span>{' '}
                      punch event(s) to{' '}
                      <span className="font-semibold text-foreground">{targetReceiver?.name}</span>
                    </div>
                    <div className="font-mono text-[11px] text-muted-foreground break-all">
                      {targetReceiver?.endpointUrl}
                    </div>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Original punch records and the automatic retry pipeline are never modified. Each
                    resend is recorded as a <b>Manual</b> delivery attempt in the audit trail.
                  </div>
                  <div className="max-h-56 overflow-auto rounded-md border border-border/60 divide-y divide-border/40">
                    {selectedEventIds.slice(0, 50).map((id) => (
                      <div
                        key={id}
                        className="px-2.5 py-1.5 font-mono text-[10px] text-muted-foreground"
                      >
                        {id}
                      </div>
                    ))}
                    {selectedEventIds.length > 50 && (
                      <div className="px-2.5 py-1.5 text-[10px] text-muted-foreground">
                        +{selectedEventIds.length - 50} more…
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="rounded-md border border-border/60 divide-y divide-border/40">
                  {result.results.map((r, i) => (
                    <div key={i} className="flex items-center gap-2 px-2.5 py-2 text-xs">
                      {r.success ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 text-danger-500 shrink-0" />
                      )}
                      <span className="font-mono text-[10px] text-muted-foreground truncate max-w-[140px]">
                        {r.eventId}
                      </span>
                      <span className="text-muted-foreground flex-1 truncate">{r.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="border-t border-border/60 bg-muted/20 p-3 flex items-center justify-end gap-2 shrink-0">
              {result ? (
                <>
                  {result.summary.failed > 0 && (
                    <>
                      <Button variant="outline" size="sm" onClick={downloadFailed}>
                        <Download className="h-3.5 w-3.5 mr-1.5" /> Failed
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={retryFailed}
                        disabled={resending || resendLocked}
                        title={resendLocked ? resendLockReason : undefined}
                        className="text-amber-600 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/10"
                      >
                        {resending ? (
                          <RefreshCw className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                        ) : (
                          <Zap className="h-3.5 w-3.5 mr-1.5" />
                        )}
                        Retry {result.summary.failed} failed
                      </Button>
                    </>
                  )}
                  <Button size="sm" onClick={() => setConfirmOpen(false)}>
                    Done
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setConfirmOpen(false)}
                    disabled={resending}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    onClick={runResend}
                    disabled={resending || resendLocked}
                    title={resendLocked ? resendLockReason : undefined}
                  >
                    {resending ? (
                      <>
                        <RefreshCw className="h-3.5 w-3.5 mr-1.5 animate-spin" /> Resending…
                      </>
                    ) : (
                      <>
                        <Send className="h-3.5 w-3.5 mr-1.5" /> Resend {selectedEventIds.length}
                      </>
                    )}
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Detail drawer */}
      {(detail || detailLoading) && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="absolute inset-0 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
            onClick={() => {
              setDetail(null);
              setDetailLoading(false);
            }}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Delivery detail"
            className="relative h-full w-full max-w-2xl bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right-[100%] duration-300 ease-out"
          >
            <div className="p-4 border-b border-border/60 flex items-center justify-between bg-muted/20 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="p-2 rounded-lg bg-primary/10 text-primary border border-primary/20 shrink-0">
                  <ListChecks className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-foreground truncate">Delivery history</h2>
                  <p className="text-[11px] text-muted-foreground font-mono truncate">
                    {detail?.eventId}
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  setDetail(null);
                  setDetailLoading(false);
                }}
                aria-label="Close"
                className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {detailLoading && !detail ? (
              <div className="flex-1 flex items-center justify-center gap-2 p-8 text-xs text-muted-foreground">
                <RefreshCw className="h-4 w-4 animate-spin" /> Loading…
              </div>
            ) : detail ? (
              <div className="flex-1 overflow-y-auto p-4 space-y-5 text-sm">
                {detail.punch && (
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="p-3 rounded-lg bg-muted/20 border border-border/40 space-y-1">
                      <div className="text-muted-foreground font-semibold">EMPLOYEE</div>
                      <div className="font-bold text-foreground">
                        {detail.punch.employeeName || detail.punch.employeeId}
                      </div>
                      <div className="text-muted-foreground font-mono">
                        {detail.punch.employeeId}
                      </div>
                      <div className="text-muted-foreground">{detail.punch.department}</div>
                    </div>
                    <div className="p-3 rounded-lg bg-muted/20 border border-border/40 space-y-1">
                      <div className="text-muted-foreground font-semibold">PUNCH</div>
                      <div className="text-foreground">
                        {detail.punch.punchType} · {detail.punch.vendor}
                      </div>
                      <div className="text-muted-foreground font-mono">
                        {detail.punch.deviceCode}
                      </div>
                      <div className="text-muted-foreground">
                        {detail.punch.punchTime
                          ? new Date(detail.punch.punchTime).toLocaleString()
                          : ''}
                      </div>
                    </div>
                  </div>
                )}

                <div>
                  <div className="text-xs font-semibold text-muted-foreground mb-1.5">
                    ATTEMPT HISTORY ({detail.attempts.length})
                  </div>
                  <div className="rounded-md border border-border/60 divide-y divide-border/40">
                    {detail.attempts.length === 0 ? (
                      <div className="px-3 py-4 text-xs text-muted-foreground text-center">
                        No delivery attempts recorded yet.
                      </div>
                    ) : (
                      detail.attempts.map((a) => (
                        <div key={a.id} className="px-3 py-2 text-xs space-y-0.5">
                          <div className="flex items-center gap-2">
                            <AttemptBadge status={a.status} />
                            <Badge
                              variant="outline"
                              className={`text-[9px] ${
                                a.triggerSource === 'MANUAL'
                                  ? 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/30'
                                  : 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30'
                              }`}
                            >
                              {a.triggerSource === 'MANUAL' ? 'Manual' : 'Auto'}
                            </Badge>
                            <span className="text-muted-foreground">
                              #{a.attemptNumber} · {a.receiverName}
                            </span>
                            <span className="ml-auto text-[10px] text-muted-foreground">
                              {new Date(a.createdAt).toLocaleString()}
                            </span>
                          </div>
                          <div className="text-[10px] text-muted-foreground font-mono">
                            {a.httpStatusCode ? `HTTP ${a.httpStatusCode}` : 'network error'}
                            {a.latencyMs != null ? ` · ${a.latencyMs}ms` : ''}
                            {a.actor ? ` · by ${a.actor}` : ''}
                            {a.errorMessage ? ` · ${a.errorMessage}` : ''}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div>
                  <div className="text-xs font-semibold text-muted-foreground mb-1.5">
                    ORIGINAL PAYLOAD
                  </div>
                  <pre className="p-3 rounded-lg bg-background text-[11px] font-mono text-muted-foreground overflow-x-auto max-h-56 border border-border/60">
                    {JSON.stringify(detail.payload, null, 2)}
                  </pre>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* New-receiver drawer (reuses the Integrations create API) */}
      {newRecvOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="absolute inset-0 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
            onClick={() => !nrSaving && setNewRecvOpen(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Add receiver"
            className="relative h-full w-full max-w-md bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right-[100%] duration-300 ease-out"
          >
            <div className="p-4 border-b border-border/60 flex items-center justify-between bg-muted/20 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-primary/10 text-primary border border-primary/20">
                  <Send className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-foreground">Add a webhook receiver</h2>
                  <p className="text-[11px] text-muted-foreground">
                    Registers a new endpoint (with signing) and selects it to resend to.
                  </p>
                </div>
              </div>
              <button
                onClick={() => !nrSaving && setNewRecvOpen(false)}
                aria-label="Close"
                className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              <div>
                <label className="text-[11px] text-muted-foreground mb-1 block">
                  Name <span className="text-danger-500">*</span>
                </label>
                <Input
                  value={nrName}
                  onChange={(e) => setNrName(e.target.value)}
                  placeholder="HRMS Primary Webhook"
                  className="h-9 text-sm"
                />
              </div>
              <div>
                <label className="text-[11px] text-muted-foreground mb-1 block">
                  Endpoint URL <span className="text-danger-500">*</span>
                </label>
                <Input
                  value={nrUrl}
                  onChange={(e) => {
                    setNrUrl(e.target.value);
                    if (nrReach) setNrReach(null);
                  }}
                  placeholder="https://hrms.example.com/api/attendance/webhook"
                  className="h-9 text-sm font-mono"
                />
              </div>
              <div>
                <label className="text-[11px] text-muted-foreground mb-1 block">Signing mode</label>
                <select
                  value={nrAuth}
                  onChange={(e) => {
                    setNrAuth(e.target.value);
                    if (nrReach) setNrReach(null);
                  }}
                  className="w-full h-9 px-2 rounded-md border border-input bg-background text-sm"
                >
                  <option value="HMAC_SHA256">HMAC-SHA256 (shared secret)</option>
                  <option value="ED25519">Ed25519 (public / private key)</option>
                  <option value="NONE">None</option>
                </select>
              </div>
              <p className="text-[11px] text-muted-foreground">
                The signing key is generated and shown on the{' '}
                <a href="/integrations" className="underline">
                  Integrations &amp; Outbox
                </a>{' '}
                page, where you can also send a test dispatch.
              </p>
              {nrError && (
                <p className="text-xs text-danger-500 flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3" /> {nrError}
                </p>
              )}
            </div>

            <div className="border-t border-border/60 bg-muted/20 p-3 space-y-2.5 shrink-0">
              {/* Pre-save signed test dispatch result. Records nothing. */}
              {nrReach && (
                <div
                  className={`text-xs space-y-1 ${
                    nrReach.success
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : nrReach.reachable
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  <p className="flex items-center gap-1.5">
                    {nrReach.success ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    )}
                    {nrReach.success
                      ? `Test webhook delivered — HTTP ${nrReach.httpStatus} in ${nrReach.latencyMs}ms`
                      : nrReach.reachable
                        ? `Endpoint responded HTTP ${nrReach.httpStatus} in ${nrReach.latencyMs}ms${
                            nrReach.provisional
                              ? ' — create it, register its signing key on the receiver, then Test'
                              : ' — delivery not accepted'
                          }`
                        : `Not reachable — ${nrReach.error ?? 'no response'}`}
                  </p>
                  {nrReach.signature && (
                    <p className="font-mono text-[10px] opacity-80 break-all text-muted-foreground">
                      X-Attendance-Signature: {nrReach.signature}
                    </p>
                  )}
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={testReachability}
                  disabled={nrReachTesting || !nrUrl.trim()}
                >
                  <Zap className={`h-3.5 w-3.5 mr-1.5 ${nrReachTesting ? 'animate-pulse' : ''}`} />
                  {nrReachTesting ? 'Testing…' : 'Test reachability'}
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setNewRecvOpen(false)}
                    disabled={nrSaving}
                  >
                    Cancel
                  </Button>
                  <Button size="sm" onClick={createReceiver} disabled={nrSaving}>
                    {nrSaving ? (
                      <>
                        <RefreshCw className="h-3.5 w-3.5 mr-1.5 animate-spin" /> Creating…
                      </>
                    ) : (
                      <>
                        <Plus className="h-3.5 w-3.5 mr-1.5" /> Create &amp; select
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ----------------------------- Sub-components -----------------------------

function Tile({
  label,
  value,
  tone,
  icon: Icon,
  active,
  onClick,
}: {
  label: string;
  value?: number;
  tone: 'good' | 'warn' | 'bad' | 'neutral';
  icon: React.ComponentType<{ className?: string }>;
  active?: boolean;
  onClick?: () => void;
}) {
  const cls = {
    good: 'text-emerald-600 dark:text-emerald-400',
    warn: 'text-amber-600 dark:text-amber-400',
    bad: 'text-danger-600 dark:text-danger-400',
    neutral: 'text-foreground',
  }[tone];
  return (
    <Card
      onClick={onClick}
      className={`border-border bg-card transition-colors ${
        onClick ? 'cursor-pointer hover:border-primary/40' : ''
      } ${active ? 'ring-1 ring-primary/50 border-primary/50' : ''}`}
    >
      <CardContent className="p-3 flex items-center justify-between">
        <div>
          <div className="text-[10px] text-muted-foreground">{label}</div>
          {value === undefined ? (
            <div className="h-6 w-10 rounded bg-muted animate-pulse mt-0.5" />
          ) : (
            <div className={`text-xl font-bold ${cls}`}>{value}</div>
          )}
        </div>
        <Icon className={`h-4 w-4 ${cls} opacity-70`} />
      </CardContent>
    </Card>
  );
}

function Seg({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) {
  return (
    <div className="flex items-center rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
      <span className="px-1.5 text-[10px] text-muted-foreground font-semibold">{label}</span>
      {options.map(([v, l]) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          className={`px-2 py-1 rounded-md transition-colors ${
            value === v
              ? 'bg-background text-foreground font-semibold shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

function StatusBadge({ status, manual }: { status: DeliveryStatus; manual: boolean }) {
  const map: Record<DeliveryStatus, string> = {
    DELIVERED: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
    FAILED: 'bg-danger-500/10 text-danger-600 dark:text-danger-400 border-danger-500/30',
    RETRYING: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30',
    PENDING: 'bg-muted text-muted-foreground border-border',
  };
  const label =
    status === 'DELIVERED' && manual
      ? 'Recovered'
      : status.charAt(0) + status.slice(1).toLowerCase();
  return (
    <Badge variant="outline" className={`text-[10px] font-semibold ${map[status]}`}>
      {label}
    </Badge>
  );
}

function AttemptBadge({ status }: { status: string }) {
  const cls =
    status === 'SUCCESS'
      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
      : status === 'RETRYABLE'
        ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30'
        : 'bg-danger-500/10 text-danger-600 dark:text-danger-400 border-danger-500/30';
  return (
    <Badge variant="outline" className={`text-[9px] font-semibold ${cls}`}>
      {status}
    </Badge>
  );
}
