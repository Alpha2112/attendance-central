'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { useAuth } from '@/lib/auth';
import {
  Send,
  CheckCircle2,
  Clock,
  Sparkles,
  Zap,
  Lock,
  Copy,
  Check,
  Eye,
  Pencil,
  Trash2,
  X,
  RefreshCw,
  AlertTriangle,
  KeyRound,
  Pause,
  Play,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Can } from '@/components/can';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StatTile } from '@/components/stat-tile';
import { IntegrationEditDrawer } from '@/components/integration-edit-drawer';
import { FeatureLock, restrictionFromError, useFeatureAccess } from '@/components/feature-gate';
import { WebhookDeliveryBanner } from '@/components/webhook-delivery-banner';
import { useEntitlements } from '@/lib/entitlements';
import { copyText } from '@/lib/clipboard';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface IntegrationItem {
  id: number;
  name: string;
  targetType: string;
  endpointUrl: string;
  authType: string;
  status: string;
  setupStatus?: string;
  eventTypes: string[];
  todayCount: number;
  todaySuccess: number;
  successRate: number;
  avgLatencyMs: number;
}

interface Stats {
  backlog: number;
  deliveries24h: number;
  successRate: number;
  avgLatencyMs: number;
  activeEndpoints: number;
}

interface IntegrationDetail {
  id: number;
  name: string;
  targetType: string;
  endpointUrl: string;
  tenantId?: string | null;
  organizationId?: string | null;
  authType: string;
  status: string;
  retryLimit: number;
  timeoutMs: number;
  eventTypes: string[];
  filterRules: Record<string, unknown> | null;
  signing: {
    mode: 'HMAC' | 'ASYMMETRIC' | 'NONE';
    algorithm: string;
    signingKey: string | null;
    publicKeyPem: string | null;
    publicKeyBase64: string | null;
    signatureHeader: string;
    timestampHeader: string;
    signedContent: string;
    exampleSignature: string | null;
  };
  exampleHeaders: Record<string, string>;
  exampleBody: string;
  verifySnippet: string;
}

interface TestResult {
  id: number;
  success: boolean;
  httpStatus: number | null;
  latencyMs: number;
  error?: string | null;
  signature?: string;
}

function CopyButton({ value, className = '' }: { value: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        if (await copyText(value)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }
      }}
      className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border border-border hover:bg-muted/50 transition-colors ${className}`}
    >
      {copied ? (
        <>
          <Check className="h-3 w-3 text-emerald-500" /> Copied
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" /> Copy
        </>
      )}
    </button>
  );
}

/**
 * Right-side slide-over drawer: scrim-to-dismiss, Escape to close, body scroll
 * lock while open. The panel is a flex column so callers can place a scrollable
 * body and a sticky footer inside `children`.
 */
function Drawer({
  open,
  onClose,
  title,
  subtitle,
  icon: Icon,
  width = 'md',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: React.ComponentType<{ className?: string }>;
  width?: 'md' | 'lg' | 'xl';
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;
  const w = width === 'xl' ? 'max-w-2xl' : width === 'lg' ? 'max-w-lg' : 'max-w-md';
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative h-full w-full ${w} bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right-[100%] duration-300 ease-out`}
      >
        <div className="p-4 border-b border-border/60 flex items-center justify-between bg-muted/20 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            {Icon && (
              <div className="p-2 rounded-lg bg-primary/10 text-primary border border-primary/20 shrink-0">
                <Icon className="h-5 w-5" />
              </div>
            )}
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-foreground truncate">{title}</h2>
              {subtitle && <p className="text-[11px] text-muted-foreground">{subtitle}</p>}
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex flex-1 min-h-0 flex-col">{children}</div>
      </div>
    </div>
  );
}

export default function IntegrationsPage() {
  const { user } = useAuth();
  // Plan gate for configuring / exercising delivery (backend is authoritative).
  const webhooks = useFeatureAccess('webhooks');
  const { refresh: refreshEntitlements } = useEntitlements();
  // Label the header with the active workspace rather than a hardcoded org.
  const workspaceLabel = user?.tenantSubdomain?.toUpperCase() || 'WORKSPACE';

  const [items, setItems] = useState<IntegrationItem[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [testingId, setTestingId] = useState<number | null>(null);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);

  // In-place edit drawer (shared wizard-style component).
  const [editId, setEditId] = useState<number | null>(null);

  // Transient success/error toast (top-right).
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    window.setTimeout(() => setToast(null), 3500);
  };

  const [detail, setDetail] = useState<IntegrationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [revealKey, setRevealKey] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; name: string } | null>(null);

  const fetchAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const [listRes, statsRes] = await Promise.all([
        fetch('/api/integrations', { cache: 'no-store' }),
        fetch('/api/integrations/stats', { cache: 'no-store' }),
      ]);
      const list = (await listRes.json()) as unknown;
      const st = (await statsRes.json()) as unknown;
      if (Array.isArray(list)) setItems(list as IntegrationItem[]);
      if (st && typeof st === 'object' && 'deliveries24h' in st) setStats(st as Stats);
    } catch {
      /* keep previous state */
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  // Pause = hold: punches are kept and delivered when the receiver is resumed.
  const handleToggleDelivery = async (id: number, name: string, pause: boolean) => {
    setTogglingId(id);
    try {
      const res = await fetch(`/api/integrations/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: pause ? 'PAUSED' : 'ACTIVE' }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
        message?: string;
      };
      if (!res.ok) {
        showToast(
          body?.error?.message ||
            body?.message ||
            `Could not ${pause ? 'pause' : 'resume'} “${name}”.`,
          'error',
        );
        return;
      }
      showToast(
        pause
          ? `“${name}” paused — new punches are kept and sent when you resume.`
          : `“${name}” resumed — kept punches are being sent now.`,
      );
      await fetchAll();
    } catch {
      showToast(`Could not ${pause ? 'pause' : 'resume'} “${name}”.`, 'error');
    } finally {
      setTogglingId(null);
    }
  };

  const handleTest = async (id: number) => {
    setTestingId(id);
    setTestResult(null);
    try {
      const res = await fetch(`/api/integrations/${id}/test`, { method: 'POST' });
      if (!res.ok) {
        // A 403 plan restriction / permission error is not a delivery result.
        const body = (await res.json().catch(() => ({}))) as {
          error?: { message?: string };
          message?: string;
        };
        const restriction = restrictionFromError(body);
        if (restriction) void refreshEntitlements();
        setTestResult({
          id,
          success: false,
          httpStatus: null,
          latencyMs: 0,
          error:
            restriction?.message ||
            body?.error?.message ||
            body?.message ||
            `Test dispatch failed (HTTP ${res.status})`,
        });
        return;
      }
      const data = (await res.json()) as {
        success?: boolean;
        httpStatus?: number | null;
        latencyMs?: number;
        error?: string | null;
        sentRequest?: { headers?: Record<string, string> };
      };
      setTestResult({
        id,
        success: Boolean(data.success),
        httpStatus: data.httpStatus ?? null,
        latencyMs: data.latencyMs ?? 0,
        error: data.error,
        signature: data.sentRequest?.headers?.['X-Attendance-Signature'],
      });
      void fetchAll();
    } catch (err: unknown) {
      setTestResult({
        id,
        success: false,
        httpStatus: null,
        latencyMs: 0,
        error: err instanceof Error ? err.message : 'Test dispatch failed',
      });
    } finally {
      setTestingId(null);
    }
  };

  const openDetail = async (id: number) => {
    setDetailLoading(true);
    setRevealKey(false);
    setDetail(null);
    try {
      const res = await fetch(`/api/integrations/${id}`, { cache: 'no-store' });
      const data = (await res.json()) as IntegrationDetail;
      setDetail(data);
    } catch {
      /* ignore */
    } finally {
      setDetailLoading(false);
    }
  };

  // Open the confirmation drawer (replaces the native confirm popup).
  const requestDelete = (id: number, name?: string) => {
    setDeleteTarget({ id, name: name || `Integration #${id}` });
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const { id } = deleteTarget;
    setDeletingId(id);
    try {
      const res = await fetch(`/api/integrations/${id}`, { method: 'DELETE' });
      setDetail(null);
      void fetchAll();
      if (res.ok) {
        showToast('Webhook subscription deleted');
      } else {
        const body = (await res.json().catch(() => ({}))) as {
          error?: { message?: string };
          message?: string;
        };
        showToast(
          body?.error?.message || body?.message || 'Failed to delete subscription',
          'error',
        );
      }
    } catch {
      showToast('Failed to delete subscription', 'error');
    } finally {
      setDeletingId(null);
      setDeleteTarget(null);
    }
  };

  const fmtPct = (n: number): string => `${Number.isInteger(n) ? n : n.toFixed(2)}%`;

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* Toast */}
      {toast && (
        <div
          className={`fixed top-5 right-5 z-[60] px-4 py-3 rounded-lg shadow-2xl backdrop-blur-md flex items-center gap-2.5 text-xs font-medium border animate-in slide-in-from-top-4 duration-200 ${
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
          <span>{toast.text}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Badge
              variant="outline"
              className="text-xs font-semibold px-2 py-0.5 bg-muted/60 text-muted-foreground"
            >
              Outbound Dispatch
            </Badge>
            <Badge variant="outline" className="text-xs font-mono text-muted-foreground">
              {workspaceLabel}
            </Badge>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <Send className="h-6 w-6 text-primary" />
            Outbound Integrations & Transactional Outbox
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Real-time, per-company punch delivery via the transactional outbox — HMAC-SHA256 or
            Ed25519 signing, exponential backoff, and DLQ routing.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="font-semibold"
            onClick={() => void fetchAll()}
            disabled={refreshing}
          >
            <RefreshCw className={`h-4 w-4 mr-1.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Can perm="integrations.create">
            <span title={webhooks.restricted ? webhooks.reason : undefined}>
              <Button
                size="sm"
                className="font-semibold shadow-xs"
                disabled={webhooks.restricted}
                onClick={() => {
                  window.location.href = '/integrations/setup';
                }}
              >
                <Sparkles className="h-4 w-4 mr-1.5" />
                Register integration
                <FeatureLock feature="webhooks" className="ml-1.5" />
              </Button>
            </span>
          </Can>
        </div>
      </div>

      <WebhookDeliveryBanner />

      {/* Test result banner */}
      {testResult && (
        <div
          className={`p-3.5 rounded-lg border text-xs flex items-start gap-2 animate-in slide-in-from-top-2 ${
            testResult.success
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
              : 'bg-danger-500/10 border-danger-500/30 text-danger-700 dark:text-danger-300'
          }`}
        >
          {testResult.success ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-danger-500 shrink-0 mt-0.5" />
          )}
          <div className="space-y-0.5">
            <div className="font-semibold">
              {testResult.success
                ? `Test webhook delivered — HTTP ${testResult.httpStatus} in ${testResult.latencyMs}ms`
                : `Test webhook failed${testResult.httpStatus ? ` — HTTP ${testResult.httpStatus}` : ''} (${testResult.latencyMs}ms)`}
            </div>
            {testResult.signature && (
              <div className="font-mono text-[10px] opacity-80 break-all">
                X-Attendance-Signature: {testResult.signature}
              </div>
            )}
            {!testResult.success && testResult.error && (
              <div className="font-mono text-[10px] opacity-80 break-all">{testResult.error}</div>
            )}
          </div>
          <button
            className="ml-auto opacity-60 hover:opacity-100"
            onClick={() => setTestResult(null)}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Metrics Row — compact, real outbox telemetry */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatTile
          title="Outbox State"
          value={stats ? `${stats.backlog}` : '—'}
          delta={stats ? (stats.backlog === 0 ? 'published' : 'pending') : undefined}
          deltaType={stats && stats.backlog === 0 ? 'positive' : 'neutral'}
          hint="backlog pending"
          icon={Send}
        />
        <StatTile
          title="Deliveries (24h)"
          value={stats ? stats.deliveries24h.toLocaleString() : '—'}
          delta={
            stats
              ? `${stats.activeEndpoints} endpoint${stats.activeEndpoints === 1 ? '' : 's'}`
              : undefined
          }
          deltaType="neutral"
          hint="signed dispatches"
          icon={Sparkles}
        />
        <StatTile
          title="Success Rate"
          value={stats ? fmtPct(stats.successRate) : '—'}
          delta={stats ? (stats.successRate >= 99 ? 'healthy' : 'degraded') : undefined}
          deltaType={stats && stats.successRate >= 99 ? 'positive' : 'negative'}
          hint="5xx / 429 retried"
          icon={CheckCircle2}
        />
        <StatTile
          title="Avg Latency"
          value={stats ? `${stats.avgLatencyMs}ms` : '—'}
          delta={stats ? (stats.avgLatencyMs < 100 ? 'sub-100ms' : 'nominal') : undefined}
          deltaType="positive"
          hint="dispatcher pool"
          icon={Clock}
        />
      </div>

      {/* Table */}
      <Card className="border-border bg-card shadow-xs">
        <CardHeader className="p-4 pb-3 border-b border-border/80">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base font-semibold text-foreground">
                Registered Subscriptions & Webhooks
              </CardTitle>
              <CardDescription className="text-xs text-muted-foreground">
                Configured webhooks receive canonical normalized attendance events via HTTPS with
                signing.
              </CardDescription>
            </div>
            <Badge variant="outline" className="text-xs font-mono">
              {items.length} Active Endpoints
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow className="border-border/80 bg-muted/20 text-xs">
                <TableHead className="font-semibold">Integration Name</TableHead>
                <TableHead className="font-semibold">Type</TableHead>
                <TableHead className="font-semibold">Endpoint URL</TableHead>
                <TableHead className="font-semibold">Auth &amp; Signing</TableHead>
                <TableHead className="font-semibold">Status</TableHead>
                <TableHead className="font-semibold">Today / Success</TableHead>
                <TableHead className="font-semibold">Avg Latency</TableHead>
                <TableHead className="font-semibold text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && (
                <TableRow>
                  <TableCell colSpan={8} className="py-8 text-center text-xs text-muted-foreground">
                    Loading integrations…
                  </TableCell>
                </TableRow>
              )}
              {!loading && items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8} className="py-8 text-center text-xs text-muted-foreground">
                    No webhook subscriptions yet. Click <strong>Register integration</strong> to set
                    one up with the guided wizard.
                  </TableCell>
                </TableRow>
              )}
              {items.map((item) => (
                <TableRow
                  key={item.id}
                  className="border-border/40 hover:bg-muted/30 transition-colors text-sm"
                >
                  <TableCell className="py-3 font-semibold text-foreground">
                    <a href={`/integrations/${item.id}`} className="hover:underline">
                      {item.name}
                    </a>
                  </TableCell>
                  <TableCell className="py-3">
                    <Badge variant="outline" className="text-[10px] font-mono">
                      {item.targetType}
                    </Badge>
                  </TableCell>
                  <TableCell className="py-3 font-mono text-xs text-muted-foreground truncate max-w-[200px]">
                    {item.endpointUrl}
                  </TableCell>
                  <TableCell className="py-3">
                    <Badge
                      variant="outline"
                      className="bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/30 text-[10px] font-semibold gap-1"
                    >
                      <Lock className="w-2.5 h-2.5" />
                      {item.authType}
                    </Badge>
                  </TableCell>
                  <TableCell className="py-3">
                    <Badge
                      variant="outline"
                      className={`text-[10px] font-semibold ${
                        item.status === 'ACTIVE'
                          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                          : item.status === 'PAUSED'
                            ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30'
                            : 'bg-muted text-muted-foreground border-border'
                      }`}
                      title={
                        item.status === 'PAUSED'
                          ? 'Paused — new punches are kept and sent when you resume'
                          : undefined
                      }
                    >
                      {item.status}
                    </Badge>
                    {item.setupStatus && item.setupStatus !== 'ACTIVE' && (
                      <div className="mt-1">
                        <Can
                          perm="integrations.edit"
                          fallback={
                            <span
                              title='Continuing setup requires the "Edit Integration" permission.'
                              className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-600/70 dark:text-amber-400/70"
                            >
                              <Sparkles className="h-3 w-3" />
                              {item.setupStatus.replace(/_/g, ' ').toLowerCase()}
                            </span>
                          }
                        >
                          <a
                            href={`/integrations/setup?id=${item.id}`}
                            className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-600 hover:underline dark:text-amber-400"
                          >
                            <Sparkles className="h-3 w-3" />
                            {item.setupStatus.replace(/_/g, ' ').toLowerCase()} · continue
                          </a>
                        </Can>
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="py-3 text-xs">
                    <span className="font-semibold text-foreground">
                      {item.todayCount.toLocaleString()}
                    </span>{' '}
                    <span className="text-emerald-600 dark:text-emerald-400 font-mono text-[11px]">
                      ({fmtPct(item.successRate)})
                    </span>
                  </TableCell>
                  <TableCell className="py-3 font-mono text-xs text-muted-foreground">
                    {item.avgLatencyMs}ms
                  </TableCell>
                  <TableCell className="py-3 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs font-medium"
                        onClick={() => void openDetail(item.id)}
                      >
                        <Eye className="h-3 w-3 mr-1" />
                        Details
                      </Button>
                      <Can perm="integrations.test">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs font-medium"
                          disabled={testingId === item.id || webhooks.restricted}
                          title={webhooks.restricted ? webhooks.reason : undefined}
                          onClick={() => void handleTest(item.id)}
                        >
                          <Zap
                            className={`h-3 w-3 mr-1 ${testingId === item.id ? 'animate-pulse' : ''}`}
                          />
                          {testingId === item.id ? 'Dispatching…' : 'Test'}
                        </Button>
                      </Can>
                      <Can perm="integrations.edit">
                        {item.status === 'ACTIVE' && (
                          // Pausing only stops delivery — allowed even on a restricted plan.
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-xs font-medium"
                            title="Pause delivery — punches are kept and sent when you resume"
                            aria-label={`Pause delivery to ${item.name}`}
                            disabled={togglingId === item.id}
                            onClick={() => void handleToggleDelivery(item.id, item.name, true)}
                          >
                            <Pause className="h-3 w-3" />
                          </Button>
                        )}
                        {item.status === 'PAUSED' && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-xs font-medium text-emerald-700 dark:text-emerald-400"
                            title={
                              webhooks.restricted
                                ? webhooks.reason
                                : 'Resume delivery — kept punches are sent right away'
                            }
                            aria-label={`Resume delivery to ${item.name}`}
                            disabled={togglingId === item.id || webhooks.restricted}
                            onClick={() => void handleToggleDelivery(item.id, item.name, false)}
                          >
                            <Play className="h-3 w-3" />
                          </Button>
                        )}
                      </Can>
                      <Can perm="integrations.edit">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-xs font-medium"
                          title={webhooks.restricted ? webhooks.reason : 'Edit'}
                          disabled={webhooks.restricted}
                          onClick={() => setEditId(item.id)}
                        >
                          <Pencil className="h-3 w-3" />
                        </Button>
                      </Can>
                      {/* Delete is access-removal: allowed even on an expired/downgraded plan. */}
                      <Can perm="integrations.delete">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-xs font-medium text-danger-500 border-danger-500/30 hover:bg-danger-500/10"
                          title="Delete"
                          disabled={deletingId === item.id}
                          onClick={() => requestDelete(item.id, item.name)}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </Can>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Detail drawer */}
      <Drawer
        open={!!(detail || detailLoading)}
        onClose={() => {
          setDetail(null);
          setDetailLoading(false);
        }}
        title={detail ? detail.name : 'Loading…'}
        subtitle="Webhook signing keys, headers, and verification."
        icon={Lock}
        width="xl"
      >
        {detailLoading && !detail && (
          <div className="flex-1 flex items-center justify-center gap-2 p-10 text-xs text-muted-foreground">
            <RefreshCw className="h-4 w-4 animate-spin" /> Loading webhook details…
          </div>
        )}
        {detail && (
          <>
            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-sm">
              {/* Endpoint + meta */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Endpoint URL" value={detail.endpointUrl} mono copy />
                <Field label="Signing Mode" value={detail.signing.algorithm} />
                <Field label="Status" value={detail.status} />
                <Field label="Event Types" value={detail.eventTypes.join(', ')} />
                {detail.filterRules && Object.keys(detail.filterRules).length > 0 && (
                  <Field
                    label="Delivery Filters"
                    value={Object.entries(detail.filterRules)
                      .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('/') : String(v)}`)
                      .join(', ')}
                    mono
                  />
                )}
              </div>

              {/* Signing material: HMAC shared secret, Ed25519 public key, or unsigned */}
              {detail.signing.mode === 'HMAC' && detail.signing.signingKey && (
                <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/5 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                      <Lock className="h-3.5 w-3.5 text-indigo-500" /> HMAC Signing Key (
                      {detail.signing.algorithm})
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setRevealKey((v) => !v)}
                        className="text-[11px] px-2 py-1 rounded-md border border-border hover:bg-muted/50"
                      >
                        {revealKey ? 'Hide' : 'Reveal'}
                      </button>
                      <CopyButton value={detail.signing.signingKey} />
                    </div>
                  </div>
                  <code className="block font-mono text-[11px] break-all bg-background/70 rounded px-2 py-1.5">
                    {revealKey
                      ? detail.signing.signingKey
                      : `${detail.signing.signingKey.slice(0, 8)}${'•'.repeat(40)}`}
                  </code>
                  <p className="text-[11px] text-muted-foreground">
                    This is a <strong>shared secret</strong> — configure your receiver with it to
                    verify the <code className="font-mono">{detail.signing.signatureHeader}</code>{' '}
                    header.
                  </p>
                </div>
              )}

              {detail.signing.mode === 'ASYMMETRIC' && detail.signing.publicKeyPem && (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                      <KeyRound className="h-3.5 w-3.5 text-emerald-500" /> Ed25519 Public Key
                    </span>
                    <CopyButton value={detail.signing.publicKeyPem} />
                  </div>
                  <code className="block font-mono text-[10px] whitespace-pre-wrap break-all bg-background/70 rounded px-2 py-1.5">
                    {detail.signing.publicKeyPem}
                  </code>
                  {detail.signing.publicKeyBase64 && (
                    <div className="flex items-center justify-between gap-2">
                      <code className="font-mono text-[10px] break-all text-muted-foreground">
                        raw: {detail.signing.publicKeyBase64}
                      </code>
                      <CopyButton value={detail.signing.publicKeyBase64} className="scale-90" />
                    </div>
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    Safe to store. Verify the{' '}
                    <code className="font-mono">{detail.signing.signatureHeader}</code> header
                    (prefix <code className="font-mono">ed25519=</code>) with this public key. The
                    private key is never stored or exposed.
                  </p>
                </div>
              )}

              {detail.signing.mode === 'NONE' && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    Requests to this endpoint are <strong>not signed</strong>. Enable HMAC or
                    Ed25519 to let the receiver verify authenticity.
                  </p>
                </div>
              )}

              {/* Headers */}
              <Block
                title="Request Headers"
                copyValue={Object.entries(detail.exampleHeaders)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join('\n')}
              >
                <div className="space-y-1">
                  {Object.entries(detail.exampleHeaders).map(([k, v]) => (
                    <div key={k} className="font-mono text-[11px] break-all">
                      <span className="text-indigo-500">{k}</span>
                      <span className="text-muted-foreground">: {v}</span>
                    </div>
                  ))}
                </div>
              </Block>

              {/* Body */}
              <Block title="Example Request Body" copyValue={detail.exampleBody}>
                <pre className="font-mono text-[11px] whitespace-pre-wrap break-all max-h-56 overflow-y-auto">
                  {detail.exampleBody}
                </pre>
              </Block>

              {/* Verify snippet */}
              <Block
                title="Verify Signature (Node.js)"
                copyValue={detail.verifySnippet}
                subtitle={`Signed content: ${detail.signing.signedContent}`}
              >
                <pre className="font-mono text-[11px] whitespace-pre-wrap break-all bg-background/70 rounded p-2">
                  {detail.verifySnippet}
                </pre>
              </Block>
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/20 p-3 shrink-0">
              <Can perm="integrations.delete">
                <Button
                  variant="outline"
                  size="sm"
                  className="text-danger-500 border-danger-500/30 hover:bg-danger-500/10"
                  onClick={() => requestDelete(detail.id, detail.name)}
                >
                  <Trash2 className="h-3.5 w-3.5 mr-1" /> Delete
                </Button>
              </Can>
              <div className="flex items-center gap-2">
                <Can perm="integrations.edit">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={webhooks.restricted}
                    title={webhooks.restricted ? webhooks.reason : undefined}
                    onClick={() => {
                      setEditId(detail.id);
                      setDetail(null);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5 mr-1" /> Edit
                  </Button>
                </Can>
                <Can perm="integrations.test">
                  <Button
                    size="sm"
                    className="font-semibold"
                    disabled={testingId === detail.id || webhooks.restricted}
                    title={webhooks.restricted ? webhooks.reason : undefined}
                    onClick={() => void handleTest(detail.id)}
                  >
                    <Zap className="h-3.5 w-3.5 mr-1" />
                    {testingId === detail.id ? 'Dispatching…' : 'Send Test Dispatch'}
                    <FeatureLock feature="webhooks" className="ml-1.5" />
                  </Button>
                </Can>
              </div>
            </div>
          </>
        )}
      </Drawer>

      {/* Delete confirmation — side drawer (replaces the native confirm popup) */}
      <Drawer
        open={!!deleteTarget}
        onClose={() => deletingId === null && setDeleteTarget(null)}
        title="Delete Webhook Subscription"
        subtitle="This action cannot be undone"
        icon={Trash2}
        width="md"
      >
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="rounded-lg border border-danger-500/30 bg-danger-500/5 p-3.5 flex gap-3">
            <AlertTriangle className="h-5 w-5 text-danger-500 shrink-0 mt-0.5" />
            <div className="space-y-1 text-sm">
              <p className="font-medium text-foreground">Delete “{deleteTarget?.name}”?</p>
              <p className="text-xs text-muted-foreground">
                The webhook subscription will stop receiving attendance events immediately. Past
                delivery attempts are kept for audit, but this receiver can no longer be selected
                for automatic delivery or manual recovery.
              </p>
            </div>
          </div>
        </div>
        <div className="border-t border-border/60 bg-muted/20 p-3 flex items-center justify-end gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setDeleteTarget(null)}
            disabled={deletingId !== null}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            className="bg-danger-600 hover:bg-danger-700 text-white font-semibold"
            onClick={() => void confirmDelete()}
            disabled={deletingId !== null}
          >
            {deletingId !== null ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 mr-1.5 animate-spin" /> Deleting…
              </>
            ) : (
              <>
                <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Delete subscription
              </>
            )}
          </Button>
        </div>
      </Drawer>

      {/* Shared in-place edit drawer */}
      <IntegrationEditDrawer
        id={editId}
        open={editId !== null}
        onClose={() => setEditId(null)}
        onSaved={() => {
          setEditId(null);
          showToast('Webhook subscription updated successfully');
          void fetchAll();
        }}
      />
    </div>
  );
}

function Field({
  label,
  value,
  mono,
  copy,
}: {
  label: string;
  value: string;
  mono?: boolean;
  copy?: boolean;
}) {
  return (
    <div>
      <div className="text-[11px] text-muted-foreground mb-0.5 flex items-center gap-2">
        {label}
        {copy && <CopyButton value={value} className="scale-90" />}
      </div>
      <div className={`text-xs text-foreground break-all ${mono ? 'font-mono' : ''}`}>{value}</div>
    </div>
  );
}

function Block({
  title,
  subtitle,
  copyValue,
  children,
}: {
  title: string;
  subtitle?: string;
  copyValue: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-foreground">{title}</span>
        <CopyButton value={copyValue} />
      </div>
      {subtitle && <p className="text-[10px] text-muted-foreground font-mono">{subtitle}</p>}
      {children}
    </div>
  );
}
