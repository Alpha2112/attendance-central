'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  HeartPulse,
  Database,
  Send,
  Inbox,
  DownloadCloud,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

interface Health {
  status: 'HEALTHY' | 'DEGRADED';
  checkedAt: string;
  database: { ok: boolean };
  webhooks: {
    windowHours: number;
    total: number;
    delivered: number;
    failed: number;
    successRate: number | null;
  };
  outbox: { byStatus: Record<string, number>; pending: number; failed: number };
  syncJobs: { windowHours: number; byStatus: Record<string, number>; failed: number };
}

type Tone = 'good' | 'warn' | 'bad';
const toneCls: Record<Tone, string> = {
  good: 'text-emerald-600 dark:text-emerald-400 border-emerald-500/30 bg-emerald-500/10',
  warn: 'text-amber-600 dark:text-amber-400 border-amber-500/30 bg-amber-500/10',
  bad: 'text-danger-600 dark:text-danger-400 border-danger-500/30 bg-danger-500/10',
};
function ToneIcon({ tone }: { tone: Tone }) {
  if (tone === 'good') return <CheckCircle2 className="h-4 w-4" />;
  if (tone === 'warn') return <AlertTriangle className="h-4 w-4" />;
  return <XCircle className="h-4 w-4" />;
}

function StatCard({
  title,
  icon: Icon,
  tone,
  headline,
  detail,
}: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: Tone;
  headline: string;
  detail: string;
}) {
  return (
    <Card>
      <CardContent className="p-5 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
            <Icon className="h-4 w-4" />
            {title}
          </span>
          {/* Status is icon + label, never color alone */}
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${toneCls[tone]}`}
          >
            <ToneIcon tone={tone} />
            {tone === 'good' ? 'OK' : tone === 'warn' ? 'Watch' : 'Issue'}
          </span>
        </div>
        <div className="text-2xl font-bold tracking-tight text-foreground">{headline}</div>
        <div className="text-[11px] text-muted-foreground leading-tight">{detail}</div>
      </CardContent>
    </Card>
  );
}

export default function SystemHealthPage() {
  const [data, setData] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/platform/health', { cache: 'no-store' });
      if (!res.ok)
        throw new Error(
          (await res.json().catch(() => ({})))?.error?.message || 'Failed to load health.',
        );
      setData(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load health.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const wh = data?.webhooks;
  const webhookTone: Tone =
    !wh || wh.successRate == null
      ? 'good'
      : wh.successRate >= 95
        ? 'good'
        : wh.successRate >= 90
          ? 'warn'
          : 'bad';
  const outboxTone: Tone = !data
    ? 'good'
    : data.outbox.failed > 0
      ? 'bad'
      : data.outbox.pending > 50
        ? 'warn'
        : 'good';
  const syncTone: Tone = !data ? 'good' : data.syncJobs.failed > 0 ? 'warn' : 'good';
  const dbTone: Tone = data?.database.ok ? 'good' : 'bad';

  return (
    <div className="space-y-6 max-w-7xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <HeartPulse className="h-5 w-5 text-danger-500" />
            System Health
          </h1>
          <p className="text-sm text-muted-foreground">
            Platform-wide integration and infrastructure status.
            {data && (
              <span className="ml-1">Checked {new Date(data.checkedAt).toLocaleTimeString()}.</span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {data && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
                data.status === 'HEALTHY' ? toneCls.good : toneCls.warn
              }`}
            >
              <ToneIcon tone={data.status === 'HEALTHY' ? 'good' : 'warn'} />
              {data.status}
            </span>
          )}
          <Button size="sm" variant="outline" onClick={() => void load()}>
            <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm text-danger-600 dark:text-danger-400">
          {error}
        </div>
      )}

      {data && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            title="Database"
            icon={Database}
            tone={dbTone}
            headline={data.database.ok ? 'Reachable' : 'Unreachable'}
            detail={
              data.database.ok ? 'Primary connection responding.' : 'Connection probe failed.'
            }
          />
          <StatCard
            title="Webhook delivery (24h)"
            icon={Send}
            tone={webhookTone}
            headline={
              wh && wh.successRate != null
                ? `${wh.successRate}%`
                : wh && wh.total === 0
                  ? 'Idle'
                  : '—'
            }
            detail={wh ? `${wh.delivered} delivered · ${wh.failed} failed of ${wh.total}` : ''}
          />
          <StatCard
            title="Outbox backlog"
            icon={Inbox}
            tone={outboxTone}
            headline={`${data.outbox.pending}`}
            detail={`${data.outbox.pending} pending · ${data.outbox.failed} failed`}
          />
          <StatCard
            title="Sync jobs (24h)"
            icon={DownloadCloud}
            tone={syncTone}
            headline={`${data.syncJobs.failed}`}
            detail={`${data.syncJobs.failed} failed in the last ${data.syncJobs.windowHours}h`}
          />
        </div>
      )}

      {/* Raw status breakdowns */}
      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Outbox events by status</CardTitle>
            </CardHeader>
            <CardContent>
              <StatusTable byStatus={data.outbox.byStatus} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Sync jobs by status (24h)</CardTitle>
            </CardHeader>
            <CardContent>
              <StatusTable byStatus={data.syncJobs.byStatus} />
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

function StatusTable({ byStatus }: { byStatus: Record<string, number> }) {
  const rows = Object.entries(byStatus).sort((a, b) => b[1] - a[1]);
  if (rows.length === 0) return <div className="text-xs text-muted-foreground">No events.</div>;
  return (
    <div className="space-y-1.5">
      {rows.map(([status, n]) => (
        <div key={status} className="flex items-center justify-between text-sm">
          <span className="font-mono text-xs text-muted-foreground">{status}</span>
          <span className="font-semibold text-foreground tabular-nums">{n}</span>
        </div>
      ))}
    </div>
  );
}
