'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TrendingUp, DollarSign, Building2, Users, RefreshCw } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { MetricCard } from '@/components/ui/metric-card';

interface SeriesPoint {
  date: string;
  signups: number;
  revenue: number;
  payments: number;
  newSubscriptions: number;
  churned: number;
}
interface PlanDist {
  code: string;
  name: string;
  currency: string;
  subscriptions: number;
  mrr: number;
}
interface Analytics {
  range: { from: string; to: string };
  currency: string;
  snapshot: {
    tenants: {
      total: number;
      active: number;
      pending: number;
      suspended: number;
      archived: number;
    };
    payingTenants: number;
    mrr: number;
    arr: number;
    subscriptionsByStatus: Record<string, number>;
    planDistribution: PlanDist[];
  };
  windowTotals: { signups: number; revenue: number; newSubscriptions: number; churned: number };
  series: SeriesPoint[];
}

const RANGES = [
  { label: '30d', days: 30 },
  { label: '90d', days: 90 },
  { label: '1y', days: 365 },
] as const;

function fmtMoney(v: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency || 'USD',
      maximumFractionDigits: 0,
    }).format(v);
  } catch {
    return `${currency} ${Math.round(v).toLocaleString()}`;
  }
}

/** Single-series column chart (inline SVG). Title names the series, so no legend. */
function Bars({
  data,
  valueOf,
  color,
  format,
}: {
  data: SeriesPoint[];
  valueOf: (p: SeriesPoint) => number;
  color: string;
  format: (v: number) => string;
}) {
  const max = Math.max(1, ...data.map(valueOf));
  const W = 720;
  const H = 160;
  const pad = { top: 8, bottom: 18, left: 0, right: 0 };
  const plotH = H - pad.top - pad.bottom;
  const n = Math.max(1, data.length);
  const slot = W / n;
  const bw = Math.max(1, Math.min(14, slot * 0.6));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-40" preserveAspectRatio="none" role="img">
      {/* recessive baseline */}
      <line
        x1={0}
        y1={pad.top + plotH}
        x2={W}
        y2={pad.top + plotH}
        className="stroke-border"
        strokeWidth={1}
      />
      {data.map((p, i) => {
        const v = valueOf(p);
        const h = (v / max) * plotH;
        const x = i * slot + (slot - bw) / 2;
        const y = pad.top + plotH - h;
        return (
          <g key={p.date}>
            <rect x={x} y={y} width={bw} height={Math.max(0, h)} rx={2} fill={color}>
              <title>{`${p.date}: ${format(v)}`}</title>
            </rect>
          </g>
        );
      })}
    </svg>
  );
}

/** Horizontal distribution bars (magnitude), single hue. */
function HBars({
  rows,
  color,
}: {
  rows: { label: string; value: number; sub?: string }[];
  color: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="space-y-2.5">
      {rows.map((r) => (
        <div key={r.label} className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-foreground">{r.label}</span>
            <span className="text-muted-foreground tabular-nums">{r.sub ?? r.value}</span>
          </div>
          <div className="h-2 rounded-full bg-muted overflow-hidden">
            <div
              className="h-full rounded-full"
              style={{ width: `${(r.value / max) * 100}%`, backgroundColor: color }}
            />
          </div>
        </div>
      ))}
      {rows.length === 0 && <div className="text-xs text-muted-foreground">No data.</div>}
    </div>
  );
}

export default function PlatformAnalyticsPage() {
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState<number>(90);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (d: number) => {
    setLoading(true);
    setError(null);
    try {
      const to = new Date();
      const from = new Date(to.getTime() - (d - 1) * 86_400_000);
      const qs = `from=${from.toISOString().slice(0, 10)}&to=${to.toISOString().slice(0, 10)}`;
      const res = await fetch(`/api/platform/analytics?${qs}`, { cache: 'no-store' });
      if (!res.ok)
        throw new Error(
          (await res.json().catch(() => ({})))?.error?.message || 'Failed to load analytics.',
        );
      setData(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load analytics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(days);
  }, [load, days]);

  const currency = data?.currency ?? 'USD';
  const statusRows = useMemo(() => {
    const m = data?.snapshot.subscriptionsByStatus ?? {};
    return Object.entries(m)
      .map(([label, value]) => ({ label, value: Number(value) }))
      .sort((a, b) => b.value - a.value);
  }, [data]);

  return (
    <div className="space-y-6 max-w-7xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-violet-500" />
            Platform Analytics
          </h1>
          <p className="text-sm text-muted-foreground">
            Revenue, growth and subscription health across every tenant.
          </p>
        </div>
        {/* Filters in one row above the charts */}
        <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-0.5">
          {RANGES.map((r) => (
            <button
              key={r.days}
              onClick={() => setDays(r.days)}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                days === r.days
                  ? 'bg-secondary text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {r.label}
            </button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2"
            onClick={() => void load(days)}
            title="Refresh"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm text-danger-600 dark:text-danger-400">
          {error}
        </div>
      )}

      {/* KPI tiles */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          title="Monthly Recurring Revenue"
          value={data ? fmtMoney(data.snapshot.mrr, currency) : '—'}
          subtext={data ? `ARR ${fmtMoney(data.snapshot.arr, currency)}` : undefined}
          icon={DollarSign}
        />
        <MetricCard
          title="Paying Tenants"
          value={data ? data.snapshot.payingTenants : '—'}
          subtext="Active subscriptions"
          icon={Building2}
        />
        <MetricCard
          title="Active Tenants"
          value={data ? data.snapshot.tenants.active : '—'}
          subtext={data ? `${data.snapshot.tenants.total} total` : undefined}
          icon={Users}
        />
        <MetricCard
          title={`Revenue (${days}d)`}
          value={data ? fmtMoney(data.windowTotals.revenue, currency) : '—'}
          subtext={data ? `${data.windowTotals.signups} new signups` : undefined}
          icon={TrendingUp}
        />
      </div>

      {/* Time series */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Revenue per day</CardTitle>
          </CardHeader>
          <CardContent>
            {data && (
              <Bars
                data={data.series}
                valueOf={(p) => p.revenue}
                color="#7c6cf0"
                format={(v) => fmtMoney(v, currency)}
              />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">New tenant signups per day</CardTitle>
          </CardHeader>
          <CardContent>
            {data && (
              <Bars
                data={data.series}
                valueOf={(p) => p.signups}
                color="#2a9d8f"
                format={(v) => `${v}`}
              />
            )}
          </CardContent>
        </Card>
      </div>

      {/* Distributions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Plan distribution &amp; MRR</CardTitle>
          </CardHeader>
          <CardContent>
            <HBars
              color="#7c6cf0"
              rows={(data?.snapshot.planDistribution ?? []).map((p) => ({
                label: p.name,
                value: p.subscriptions,
                sub: `${p.subscriptions} subs · ${fmtMoney(p.mrr, p.currency || currency)}/mo`,
              }))}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Subscriptions by status</CardTitle>
          </CardHeader>
          <CardContent>
            <HBars color="#4c86e0" rows={statusRows} />
          </CardContent>
        </Card>
      </div>

      {/* Window summary */}
      {data && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Last {days} days</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
            <div>
              <div className="text-muted-foreground text-xs">Signups</div>
              <div className="text-lg font-semibold text-foreground tabular-nums">
                {data.windowTotals.signups}
              </div>
            </div>
            <div>
              <div className="text-muted-foreground text-xs">New subscriptions</div>
              <div className="text-lg font-semibold text-foreground tabular-nums">
                {data.windowTotals.newSubscriptions}
              </div>
            </div>
            <div>
              <div className="text-muted-foreground text-xs">Churned</div>
              <div className="text-lg font-semibold text-foreground tabular-nums">
                {data.windowTotals.churned}
              </div>
            </div>
            <div>
              <div className="text-muted-foreground text-xs">Revenue</div>
              <div className="text-lg font-semibold text-foreground tabular-nums">
                {fmtMoney(data.windowTotals.revenue, currency)}
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
