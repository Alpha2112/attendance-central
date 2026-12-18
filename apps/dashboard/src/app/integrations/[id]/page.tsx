'use client';

/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ArrowLeft,
  Loader2,
  RefreshCw,
  Zap,
  Pencil,
  Copy,
  Check,
  KeyRound,
  Lock,
  ShieldCheck,
  Link2,
  Activity,
  Send,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  X,
  History,
  RotateCcw,
  Ban,
  PauseCircle,
  PlayCircle,
  Building2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Can } from '@/components/can';
import { IntegrationEditDrawer } from '@/components/integration-edit-drawer';
import { FeatureLock, restrictionFromError, useFeatureAccess } from '@/components/feature-gate';
import { WebhookDeliveryBanner } from '@/components/webhook-delivery-banner';
import { useEntitlements } from '@/lib/entitlements';
import { copyText } from '@/lib/clipboard';
import { useAuth } from '@/lib/auth';

const TABS = ['Overview', 'Configuration', 'Security', 'Delivery history'] as const;
type Tab = (typeof TABS)[number];

const SETUP_TONE: Record<string, string> = {
  ACTIVE: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
  CONFIGURED: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30',
  VERIFYING: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/30',
  FAILED: 'bg-danger-500/10 text-danger-600 dark:text-danger-400 border-danger-500/30',
  DISABLED: 'bg-muted text-muted-foreground border-border',
  REVOKED: 'bg-muted text-muted-foreground border-border',
};
const DELIVERY_TONE: Record<string, string> = {
  DELIVERED: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
  FAILED: 'bg-danger-500/10 text-danger-600 dark:text-danger-400 border-danger-500/30',
  RETRYING: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30',
  PENDING: 'bg-muted text-muted-foreground border-border',
};

function tone(map: Record<string, string>, k?: string) {
  return map[(k ?? '').toUpperCase()] ?? 'bg-muted text-muted-foreground border-border';
}

/** Mask the token segment of a token delivery URL so it isn't shown in full. */
function maskUrl(url?: string): string {
  if (!url) return '(not set)';
  return url.replace(/\/webhooks\/([^/]+)\//, (_m, t: string) => `/webhooks/${t.slice(0, 6)}…/`);
}

function CopyBtn({ value, label = 'Copy' }: { value: string; label?: string }) {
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
      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium hover:bg-muted/50"
    >
      {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
      {copied ? 'Copied' : label}
    </button>
  );
}

/** Device filter value (CSV) from the stored filterRules. */
function deviceCsvFrom(filterRules: any): string {
  const v = filterRules?.deviceCode;
  if (Array.isArray(v)) return v.join(',');
  return v == null ? '' : String(v);
}

export default function IntegrationDetailsPage() {
  const id = Number(useParams().id);
  // Plan gate: configuring, re-enabling, rotating and testing need `webhooks` on an
  // unexpired plan; disable / revoke stay available (access-removal).
  const webhooks = useFeatureAccess('webhooks');
  const recoveryAccess = useFeatureAccess('punch_log_recovery');
  const { refresh: refreshEntitlements } = useEntitlements();
  const [detail, setDetail] = useState<any>(null);
  const [deliveries, setDeliveries] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>('Overview');
  const [revealKey, setRevealKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<any>(null);
  const [endpointEdit, setEndpointEdit] = useState<string | null>(null);
  const [savingEndpoint, setSavingEndpoint] = useState(false);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  // Delivery-history filter + drill-down
  const [deliveryStatus, setDeliveryStatus] = useState<string>('');
  const [eventId2, setEventId2] = useState<string | null>(null);
  const [eventDetail, setEventDetail] = useState<any>(null);
  const [eventLoading, setEventLoading] = useState(false);
  const [resending, setResending] = useState(false);
  // Manage actions (disable / enable / rotate / revoke)
  const [pendingAction, setPendingAction] = useState<null | {
    title: string;
    body: string;
    confirmLabel: string;
    danger?: boolean;
    run: () => Promise<void>;
  }>(null);
  const [acting, setActing] = useState(false);

  // In-place edit drawer (shared wizard-style component).
  const [editOpen, setEditOpen] = useState(false);
  // Registry (orgs + tenants) only to resolve codes → names in the Routing card.
  const [orgs, setOrgs] = useState<Array<{ code: string; name: string; tenantId: number | null }>>(
    [],
  );
  const [tenants, setTenants] = useState<Array<{ id: number; code: string; name: string }>>([]);
  const { user } = useAuth();
  // The tenant registry is platform-only (`tenants.view`); tenants skip the call.
  const canListTenants = !!user?.permissions?.includes('tenants.view');

  const loadRegistry = useCallback(async () => {
    try {
      const [oRes, tRes] = await Promise.all([
        fetch('/api/organizations', { cache: 'no-store' }),
        canListTenants ? fetch('/api/tenants', { cache: 'no-store' }) : Promise.resolve(null),
      ]);
      if (oRes.ok) {
        const list = (await oRes.json()) as any[];
        if (Array.isArray(list))
          setOrgs(
            list.map((o) => ({
              code: String(o.code),
              name: String(o.name ?? o.code),
              tenantId: o.tenantId ?? null,
            })),
          );
      }
      if (tRes?.ok) {
        const list = (await tRes.json()) as any[];
        if (Array.isArray(list)) setTenants(list);
      }
    } catch {
      /* keep previous */
    }
  }, [canListTenants]);

  const notify = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3000);
  };

  const loadDetail = useCallback(async () => {
    const res = await fetch(`/api/integrations/${id}`, { cache: 'no-store' });
    if (res.ok) setDetail(await res.json());
  }, [id]);

  const loadDeliveries = useCallback(
    async (status?: string) => {
      try {
        const qs = new URLSearchParams({ integrationId: String(id), limit: '50' });
        if (status) qs.set('status', status);
        const res = await fetch(`/api/recovery/deliveries?${qs.toString()}`, { cache: 'no-store' });
        if (res.ok) {
          const d = await res.json();
          setDeliveries(Array.isArray(d?.items) ? d.items : []);
        }
      } catch {
        /* deliveries.view may be absent — show empty */
      }
    },
    [id],
  );

  useEffect(() => {
    (async () => {
      await loadDetail();
      setLoading(false);
    })();
  }, [loadDetail]);

  useEffect(() => {
    void loadDeliveries(deliveryStatus);
  }, [loadDeliveries, deliveryStatus]);

  const openEvent = async (ev: string) => {
    setEventId2(ev);
    setEventDetail(null);
    setEventLoading(true);
    try {
      const res = await fetch(`/api/recovery/deliveries/${encodeURIComponent(ev)}`, {
        cache: 'no-store',
      });
      if (res.ok) setEventDetail(await res.json());
    } catch {
      /* ignore */
    } finally {
      setEventLoading(false);
    }
  };

  const resend = async (ev: string) => {
    setResending(true);
    try {
      const res = await fetch('/api/recovery/redeliver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventIds: [ev], integrationId: id }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        if (restrictionFromError(d)) void refreshEntitlements();
        throw new Error(d?.error?.message || d?.message || 'Resend failed.');
      }
      notify('Resend queued.');
      await Promise.all([loadDeliveries(deliveryStatus), openEvent(ev)]);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Resend failed.', 'error');
    } finally {
      setResending(false);
    }
  };

  const doAdvance = async (to: string) => {
    const res = await fetch(`/api/integrations/${id}/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      throw new Error(d?.error?.message || d?.message || 'Action failed.');
    }
  };
  const doRotate = async () => {
    const res = await fetch(`/api/integrations/${id}/rotate-key`, { method: 'POST' });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      throw new Error(d?.error?.message || d?.message || 'Rotate failed.');
    }
  };
  const runPending = async () => {
    if (!pendingAction) return;
    setActing(true);
    try {
      await pendingAction.run();
      notify('Done.');
      setPendingAction(null);
      await loadDetail();
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Action failed.', 'error');
    } finally {
      setActing(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch(`/api/integrations/${id}/test`, { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        // A plan restriction / permission error is not a delivery result.
        const restriction = restrictionFromError(d);
        if (restriction) void refreshEntitlements();
        setTestResult({
          success: false,
          error:
            restriction?.message ||
            d?.error?.message ||
            d?.message ||
            `Test failed (HTTP ${res.status})`,
        });
        return;
      }
      setTestResult(d);
      void loadDeliveries(deliveryStatus);
    } catch (e) {
      setTestResult({ success: false, error: e instanceof Error ? e.message : 'Test failed' });
    } finally {
      setTesting(false);
    }
  };

  const saveEndpoint = async () => {
    if (endpointEdit == null) return;
    const url = endpointEdit.trim();
    if (!/^https?:\/\/.+/i.test(url)) {
      notify('Enter a valid http(s) URL.', 'error');
      return;
    }
    setSavingEndpoint(true);
    try {
      const res = await fetch(`/api/integrations/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpointUrl: url }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        if (restrictionFromError(d)) void refreshEntitlements();
        throw new Error(d?.error?.message || d?.message || 'Failed to update endpoint.');
      }
      notify('Endpoint updated. Run "Test connection" to verify the receiver accepts it.');
      setEndpointEdit(null);
      await loadDetail();
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Failed to update endpoint.', 'error');
    } finally {
      setSavingEndpoint(false);
    }
  };

  // Load the registry once so Overview can resolve org/tenant names.
  useEffect(() => {
    void loadRegistry();
  }, [loadRegistry]);

  // Auto-open the edit drawer when arriving with ?edit=1.
  // Depends only on `detail` so closing the drawer doesn't re-trigger it.
  useEffect(() => {
    if (detail && new URLSearchParams(window.location.search).get('edit') === '1')
      setEditOpen(true);
  }, [detail]);

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 p-16 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading integration…
      </div>
    );
  }
  if (!detail) {
    return (
      <div className="space-y-3 p-10 text-center">
        <p className="text-sm">Integration not found.</p>
        <Link href="/integrations" className="text-xs underline">
          Back to integrations
        </Link>
      </div>
    );
  }

  const setupStatus = String(detail.setupStatus ?? 'ACTIVE');
  const isActive = setupStatus === 'ACTIVE';
  const lastDelivery = deliveries[0] ?? null;
  const mode = detail.signing?.mode as string | undefined;

  const orgCode: string = detail.organizationId ?? '';
  const tenantCode: string = detail.tenantId ?? '';
  const orgMatch = orgs.find((o) => o.code === orgCode);
  const tenantMatch = tenants.find((t) => t.code === tenantCode);
  const orgLabel = orgCode
    ? orgMatch
      ? `${orgMatch.name} (${orgCode})`
      : orgCode
    : "— event's own org";
  const tenantLabel = tenantCode
    ? tenantMatch
      ? `${tenantMatch.name} (${tenantCode})`
      : tenantCode
    : '— none';

  return (
    <div className="mx-auto max-w-5xl space-y-5 pb-16">
      {toast && (
        <div
          className={`fixed right-5 top-5 z-[60] flex items-center gap-2 rounded-lg border px-4 py-2.5 text-xs font-medium shadow-lg ${
            toast.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
              : 'border-danger-500/40 bg-danger-950/90 text-danger-200'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4" />
          ) : (
            <AlertTriangle className="h-4 w-4" />
          )}
          {toast.text}
        </div>
      )}

      <Link
        href="/integrations"
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Integrations
      </Link>

      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-border pb-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2 text-xl font-bold text-foreground">
            <Send className="h-5 w-5 text-primary" /> {detail.name}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] text-muted-foreground">#{detail.id}</span>
            <Badge variant="outline" className={`text-[10px] ${tone(SETUP_TONE, setupStatus)}`}>
              {setupStatus}
            </Badge>
            <Badge variant="outline" className="text-[10px] font-mono">
              {detail.authType}
            </Badge>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!isActive && (
            <Can perm="integrations.edit">
              {webhooks.restricted ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="font-semibold"
                  disabled
                  title={webhooks.reason}
                >
                  <Sparkles className="mr-1.5 h-3.5 w-3.5" /> Continue setup
                  <FeatureLock feature="webhooks" className="ml-1.5" />
                </Button>
              ) : (
                <Link href={`/integrations/setup?id=${detail.id}`}>
                  <Button size="sm" variant="outline" className="font-semibold">
                    <Sparkles className="mr-1.5 h-3.5 w-3.5" /> Continue setup
                  </Button>
                </Link>
              )}
            </Can>
          )}
          <Button size="sm" variant="outline" onClick={() => void loadDeliveries(deliveryStatus)}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Refresh
          </Button>
          <Can perm="integrations.edit">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditOpen(true)}
              disabled={webhooks.restricted}
              title={webhooks.restricted ? webhooks.reason : undefined}
              className="font-semibold"
            >
              <Pencil className="mr-1.5 h-3.5 w-3.5" /> Edit
            </Button>
          </Can>
          <Can perm="integrations.test">
            <Button
              size="sm"
              onClick={runTest}
              disabled={testing || webhooks.restricted}
              title={webhooks.restricted ? webhooks.reason : undefined}
              className="font-semibold"
            >
              <Zap className={`mr-1.5 h-3.5 w-3.5 ${testing ? 'animate-pulse' : ''}`} />
              {testing ? 'Testing…' : 'Test connection'}
              <FeatureLock feature="webhooks" className="ml-1.5" />
            </Button>
          </Can>
        </div>
      </div>

      <WebhookDeliveryBanner />

      {testResult && (
        <div
          className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs ${
            testResult.success
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
              : 'border-danger-500/30 bg-danger-500/10 text-danger-600 dark:text-danger-400'
          }`}
        >
          {testResult.success ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <div>
            <div className="font-semibold">
              {testResult.success
                ? `Delivered — HTTP ${testResult.httpStatus} in ${testResult.latencyMs}ms`
                : `Failed${testResult.httpStatus ? ` — HTTP ${testResult.httpStatus}` : ''}`}
            </div>
            {(testResult.responseExcerpt || testResult.error) && (
              <code className="mt-0.5 block break-all font-mono text-[10px] opacity-80">
                {String(testResult.responseExcerpt || testResult.error).slice(0, 200)}
              </code>
            )}
          </div>
        </div>
      )}

      {/* Manage actions */}
      <Can perm="integrations.edit">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
          <span className="text-[11px] font-medium text-muted-foreground">Manage:</span>
          {setupStatus === 'DISABLED' ? (
            <Button
              size="sm"
              variant="outline"
              disabled={webhooks.restricted}
              title={webhooks.restricted ? webhooks.reason : undefined}
              onClick={() =>
                setPendingAction({
                  title: 'Re-enable integration',
                  body: `Resume delivery for "${detail.name}".`,
                  confirmLabel: 'Re-enable',
                  run: () => doAdvance('ACTIVE'),
                })
              }
            >
              <PlayCircle className="mr-1 h-3.5 w-3.5" /> Re-enable
              <FeatureLock feature="webhooks" className="ml-1" />
            </Button>
          ) : setupStatus !== 'REVOKED' ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setPendingAction({
                  title: 'Disable integration',
                  body: `Pause delivery for "${detail.name}". You can re-enable it any time.`,
                  confirmLabel: 'Disable',
                  run: () => doAdvance('DISABLED'),
                })
              }
            >
              <PauseCircle className="mr-1 h-3.5 w-3.5" /> Disable
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={webhooks.restricted}
            title={webhooks.restricted ? webhooks.reason : undefined}
            onClick={() =>
              setPendingAction({
                title: 'Rotate signing key',
                body: 'Generates a new signing credential and PAUSES delivery until you re-register the new key/secret on the receiver and re-verify. The old key stops working immediately.',
                confirmLabel: 'Rotate key',
                danger: true,
                run: doRotate,
              })
            }
          >
            <RotateCcw className="mr-1 h-3.5 w-3.5" /> Rotate key
            <FeatureLock feature="webhooks" className="ml-1" />
          </Button>
          {setupStatus !== 'REVOKED' && (
            <Button
              size="sm"
              variant="outline"
              className="border-danger-500/30 text-danger-600 hover:bg-danger-500/10"
              onClick={() =>
                setPendingAction({
                  title: 'Revoke integration',
                  body: `Stops delivery and marks "${detail.name}" revoked. Remember to remove its registration on the receiver too.`,
                  confirmLabel: 'Revoke',
                  danger: true,
                  run: () => doAdvance('REVOKED'),
                })
              }
            >
              <Ban className="mr-1 h-3.5 w-3.5" /> Revoke
            </Button>
          )}
        </div>
      </Can>

      {/* Tabs */}
      <div className="flex gap-1 overflow-x-auto border-b border-border/60">
        {TABS.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-xs font-medium ${
              tab === t
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {t}
            {t === 'Delivery history' && deliveries.length > 0 ? ` (${deliveries.length})` : ''}
          </button>
        ))}
      </div>

      {/* Overview */}
      {tab === 'Overview' && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card title="Status" icon={Activity}>
            <KV k="Setup status" v={setupStatus} />
            <KV k="Delivery status" v={detail.status} />
            <KV
              k="Connection"
              v={lastDelivery ? lastDelivery.status : testResult?.success ? 'DELIVERED' : '—'}
            />
            <KV
              k="Last delivery"
              v={
                lastDelivery?.lastAttemptAt
                  ? new Date(lastDelivery.lastAttemptAt).toLocaleString()
                  : '—'
              }
            />
          </Card>
          <Card title="Endpoint" icon={Link2}>
            <KV k="Delivery URL" v={maskUrl(detail.endpointUrl)} mono />
            <KV k="Authentication" v={detail.authType} />
            <KV k="Events" v={(detail.eventTypes ?? []).join(', ') || '—'} />
          </Card>
          <Card title="Routing" icon={Building2}>
            <KV k="Tenant" v={tenantLabel} />
            <KV k="Organization" v={orgLabel} />
            <KV k="Device filter" v={deviceCsvFrom(detail.filterRules) || 'all devices'} mono />
          </Card>
        </div>
      )}

      {/* Configuration */}
      {tab === 'Configuration' && (
        <div className="space-y-4">
          <Card title="Delivery endpoint" icon={Link2}>
            {endpointEdit == null ? (
              <div className="flex items-center justify-between gap-2">
                <code className="break-all font-mono text-xs text-foreground">
                  {detail.endpointUrl || '(not set)'}
                </code>
                <Can perm="integrations.edit">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={webhooks.restricted}
                    title={webhooks.restricted ? webhooks.reason : undefined}
                    onClick={() => setEndpointEdit(detail.endpointUrl || '')}
                  >
                    <Pencil className="mr-1 h-3 w-3" /> Edit
                  </Button>
                </Can>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Input value={endpointEdit} onChange={(e) => setEndpointEdit(e.target.value)} />
                <Button size="sm" onClick={saveEndpoint} disabled={savingEndpoint}>
                  {savingEndpoint ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Save'}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setEndpointEdit(null)}>
                  Cancel
                </Button>
              </div>
            )}
          </Card>
          <Card title="Delivery settings" icon={RefreshCw}>
            <KV k="Retry limit" v={String(detail.retryLimit ?? '—')} />
            <KV k="Timeout" v={`${detail.timeoutMs ?? '—'} ms`} />
            <KV
              k="Filters"
              v={
                detail.filterRules && Object.keys(detail.filterRules).length
                  ? Object.entries(detail.filterRules)
                      .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('/') : String(v)}`)
                      .join(', ')
                  : 'none (all punches)'
              }
              mono
            />
          </Card>
        </div>
      )}

      {/* Security */}
      {tab === 'Security' && (
        <div className="space-y-4">
          {mode === 'ASYMMETRIC' && detail.signing?.publicKeyPem && (
            <Card title="Ed25519 public key" icon={KeyRound}>
              <div className="mb-2 flex justify-end">
                <CopyBtn value={detail.signing.publicKeyPem} label="Copy key" />
              </div>
              <code className="block max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-background/70 px-2 py-1.5 font-mono text-[10px]">
                {detail.signing.publicKeyPem}
              </code>
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                Safe to share — the receiver verifies with this. The private key is never stored.
              </p>
            </Card>
          )}
          {mode === 'HMAC' && detail.signing?.signingKey && (
            <Card title="HMAC shared secret" icon={Lock}>
              <div className="mb-2 flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setRevealKey((v) => !v)}
                  className="rounded-md border border-border px-2 py-1 text-[11px] font-medium hover:bg-muted/50"
                >
                  {revealKey ? 'Hide' : 'Reveal'}
                </button>
                <CopyBtn value={detail.signing.signingKey} label="Copy secret" />
              </div>
              <code className="block break-all rounded bg-background/70 px-2 py-1.5 font-mono text-[11px]">
                {revealKey
                  ? detail.signing.signingKey
                  : `${String(detail.signing.signingKey).slice(0, 8)}${'•'.repeat(40)}`}
              </code>
              <p className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                Secret — both sides hold it. Keep it out of logs and shared channels.
              </p>
            </Card>
          )}
          <Card title="Signature" icon={ShieldCheck}>
            <KV k="Algorithm" v={detail.signing?.algorithm ?? '—'} />
            <KV k="Signature header" v={detail.signing?.signatureHeader ?? '—'} mono />
            <KV k="Signed content" v={detail.signing?.signedContent ?? '—'} mono />
          </Card>
          {detail.verifySnippet && (
            <Card title="Verify signature (Node.js)" icon={Lock}>
              <div className="mb-2 flex justify-end">
                <CopyBtn value={detail.verifySnippet} />
              </div>
              <pre className="whitespace-pre-wrap break-all rounded bg-background/70 p-2 font-mono text-[10px]">
                {detail.verifySnippet}
              </pre>
            </Card>
          )}
        </div>
      )}

      {/* Delivery history */}
      {tab === 'Delivery history' && (
        <div className="space-y-3">
          {/* Status filter */}
          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border/60 bg-card/40 p-1 text-xs">
            <span className="px-2 text-[11px] text-muted-foreground">Status:</span>
            {[
              ['', 'All'],
              ['DELIVERED', 'Delivered'],
              ['FAILED', 'Failed'],
              ['RETRYING', 'Retrying'],
              ['PENDING', 'Pending'],
            ].map(([val, label]) => (
              <button
                key={val}
                onClick={() => setDeliveryStatus(val)}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  deliveryStatus === val
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-muted/20 text-[10px] uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="p-3">Event</th>
                    <th className="p-3">Status</th>
                    <th className="p-3">Attempts</th>
                    <th className="p-3">HTTP</th>
                    <th className="p-3">Trigger</th>
                    <th className="p-3">Last attempt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {deliveries.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-8 text-center text-muted-foreground">
                        No delivery attempts{deliveryStatus ? ' for this filter' : ' yet'}. Run a
                        test or simulate a punch.
                      </td>
                    </tr>
                  ) : (
                    deliveries.map((d) => (
                      <tr
                        key={d.eventId}
                        onClick={() => void openEvent(d.eventId)}
                        className="cursor-pointer hover:bg-muted/30"
                      >
                        <td className="p-3 font-mono text-[11px] text-foreground">
                          {String(d.eventId).slice(0, 10)}…
                        </td>
                        <td className="p-3">
                          <Badge
                            variant="outline"
                            className={`text-[10px] ${tone(DELIVERY_TONE, d.status)}`}
                          >
                            {d.status}
                          </Badge>
                          {d.manuallyRecovered && (
                            <span className="ml-1 text-[9px] text-muted-foreground">
                              (recovered)
                            </span>
                          )}
                        </td>
                        <td className="p-3 text-muted-foreground">{d.attemptCount}</td>
                        <td className="p-3 font-mono text-muted-foreground">
                          {d.lastHttpStatus ?? '—'}
                        </td>
                        <td className="p-3 text-muted-foreground">{d.lastTrigger}</td>
                        <td className="p-3 text-muted-foreground">
                          {d.lastAttemptAt ? new Date(d.lastAttemptAt).toLocaleString() : '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Click a row to see its full attempt history and payload.
          </p>
        </div>
      )}

      {/* Manage-action confirmation drawer */}
      {pendingAction && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => !acting && setPendingAction(null)}
            aria-hidden
          />
          <div
            role="dialog"
            aria-modal="true"
            className="relative flex h-full w-full max-w-md animate-in slide-in-from-right-[100%] flex-col border-l border-border bg-card shadow-2xl duration-300"
          >
            <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 p-4">
              <h2 className="text-sm font-bold text-foreground">{pendingAction.title}</h2>
              <button
                onClick={() => !acting && setPendingAction(null)}
                className="rounded-md p-1 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 p-4 text-xs">
              <div
                className={`rounded-lg border p-3 ${
                  pendingAction.danger
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    : 'border-border bg-muted/20 text-muted-foreground'
                }`}
              >
                {pendingAction.body}
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-border/60 bg-muted/20 p-3">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setPendingAction(null)}
                disabled={acting}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                className={
                  pendingAction.danger ? 'bg-danger-600 text-white hover:bg-danger-700' : ''
                }
                onClick={() => void runPending()}
                disabled={acting}
              >
                {acting ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                {pendingAction.confirmLabel}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Per-event drill-down drawer */}
      {eventId2 && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => setEventId2(null)}
            aria-hidden
          />
          <div
            role="dialog"
            aria-modal="true"
            className="relative flex h-full w-full max-w-lg animate-in slide-in-from-right-[100%] flex-col border-l border-border bg-card shadow-2xl duration-300"
          >
            <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 p-4">
              <h2 className="text-sm font-bold text-foreground">Delivery event</h2>
              <button
                onClick={() => setEventId2(null)}
                className="rounded-md p-1 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
              {eventLoading && (
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                </div>
              )}
              {eventDetail && (
                <>
                  <div className="space-y-1">
                    <KV k="Event ID" v={eventDetail.eventId} mono />
                    <KV k="Outbox status" v={eventDetail.outboxStatus ?? '—'} />
                    {eventDetail.punch?.employeeId && (
                      <KV k="Employee" v={eventDetail.punch.employeeId} />
                    )}
                  </div>
                  <div>
                    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <History className="h-3.5 w-3.5" /> Attempt history
                    </h3>
                    <ol className="space-y-2">
                      {(eventDetail.attempts ?? []).length === 0 && (
                        <li className="text-muted-foreground">No attempts recorded.</li>
                      )}
                      {(eventDetail.attempts ?? []).map((a: any) => (
                        <li
                          key={a.id}
                          className="rounded-lg border border-border/60 bg-muted/20 p-2.5"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-foreground">
                              #{a.attemptNumber} · {a.status}
                            </span>
                            <span className="text-muted-foreground">
                              {a.createdAt ? new Date(a.createdAt).toLocaleString() : ''}
                            </span>
                          </div>
                          <div className="mt-0.5 text-muted-foreground">
                            {a.triggerSource}
                            {a.actor ? ` · ${a.actor}` : ''} · HTTP {a.httpStatusCode ?? '—'}
                            {a.latencyMs != null ? ` · ${a.latencyMs}ms` : ''}
                          </div>
                          {(a.responseExcerpt || a.errorMessage) && (
                            <code className="mt-1 block break-all font-mono text-[10px] opacity-80">
                              {String(a.responseExcerpt || a.errorMessage).slice(0, 300)}
                            </code>
                          )}
                        </li>
                      ))}
                    </ol>
                  </div>
                  {eventDetail.payload && (
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-xs font-semibold text-foreground">Payload</span>
                        <CopyBtn value={JSON.stringify(eventDetail.payload, null, 2)} />
                      </div>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-background/70 p-2 font-mono text-[10px]">
                        {JSON.stringify(eventDetail.payload, null, 2)}
                      </pre>
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-border/60 bg-muted/20 p-3">
              <Button size="sm" variant="outline" onClick={() => setEventId2(null)}>
                Close
              </Button>
              <Can perm="deliveries.recover">
                <Button
                  size="sm"
                  onClick={() => void resend(eventId2)}
                  disabled={resending || recoveryAccess.restricted || webhooks.restricted}
                  title={
                    recoveryAccess.restricted || webhooks.restricted
                      ? recoveryAccess.reason || webhooks.reason
                      : undefined
                  }
                >
                  {resending ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Resend
                </Button>
              </Can>
            </div>
          </div>
        </div>
      )}

      {/* Edit drawer — shared wizard-style component, in place */}
      <IntegrationEditDrawer
        id={editOpen ? id : null}
        open={editOpen}
        onClose={() => setEditOpen(false)}
        onSaved={() => {
          setEditOpen(false);
          notify('Integration updated.');
          void loadDetail();
        }}
      />
    </div>
  );
}

function Card({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
      <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-foreground">
        <Icon className="h-4 w-4 text-primary" /> {title}
      </h3>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function KV({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-border/30 py-1 last:border-0">
      <span className="shrink-0 text-[11px] text-muted-foreground">{k}</span>
      <span
        className={`max-w-[65%] break-all text-right text-xs text-foreground ${mono ? 'font-mono' : 'font-medium'}`}
      >
        {v}
      </span>
    </div>
  );
}
