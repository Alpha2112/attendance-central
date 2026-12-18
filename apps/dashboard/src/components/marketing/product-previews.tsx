'use client';

/**
 * Product previews for the public homepage. Each one is built from the real
 * dashboard's screens (same navigation, labels and states) but filled with
 * clearly fictional sample data — never a real tenant's devices or employees.
 */

import React, { useEffect, useState } from 'react';
import {
  Activity,
  BadgeCheck,
  Building2,
  Check,
  Cpu,
  KeyRound,
  Link2,
  Radio,
  RotateCcw,
  ShieldCheck,
  Webhook,
} from 'lucide-react';

const pill = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold';
const ok = `${pill} bg-emerald-500/12 text-emerald-700 dark:text-emerald-300`;
const warn = `${pill} bg-amber-500/15 text-amber-700 dark:text-amber-300`;
const bad = `${pill} bg-red-500/12 text-red-700 dark:text-red-300`;
const neutral = `${pill} bg-muted text-muted-foreground`;

/** Browser-window frame around a preview, with the workspace address in the bar. */
export function PreviewFrame({
  address,
  children,
  className = '',
}: {
  address: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`mk-frame overflow-hidden ${className}`}>
      <div className="flex items-center gap-2 border-b border-border/70 bg-muted/40 px-3 py-2">
        <span className="flex gap-1.5" aria-hidden>
          <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]/80" />
        </span>
        <span className="mx-auto truncate rounded-md bg-background/80 px-3 py-0.5 font-mono text-[10px] text-muted-foreground">
          {address}
        </span>
        <span className="w-10" aria-hidden />
      </div>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Hero: the delivery pipeline, device → platform → HR system
// ---------------------------------------------------------------------------

const SAMPLE_EVENTS = [
  { emp: 'EMP-1042', dev: 'Main gate', dir: 'IN', vendor: 'Hikvision' },
  { emp: 'EMP-0317', dev: 'Warehouse', dir: 'IN', vendor: 'ZKTeco' },
  { emp: 'EMP-2208', dev: 'HQ lobby', dir: 'OUT', vendor: 'Suprema' },
  { emp: 'EMP-0951', dev: 'Plant B', dir: 'IN', vendor: 'Anviz' },
  { emp: 'EMP-1180', dev: 'Main gate', dir: 'OUT', vendor: 'Hikvision' },
];

function Node({
  icon: Icon,
  title,
  sub,
  accent,
  stacked = false,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  sub: string;
  accent?: boolean;
  /** Icon above text (horizontal flow), or beside it (vertical / mobile flow). */
  stacked?: boolean;
}) {
  return (
    <div
      className={`relative z-10 flex rounded-xl border ${
        stacked
          ? 'flex-col items-center gap-2 px-2 py-3 text-center'
          : 'items-center gap-3 px-3.5 py-3'
      } ${accent ? 'border-primary/30 bg-primary text-primary-foreground shadow-lg' : 'border-border bg-card'}`}
    >
      <span
        className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
          accent ? 'bg-primary-foreground/15' : 'bg-muted'
        }`}
      >
        {accent && (
          <span
            className="mk-pulse-ring absolute inset-0 rounded-lg bg-primary-foreground/25"
            aria-hidden
          />
        )}
        <Icon className="relative h-[18px] w-[18px]" />
      </span>
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold leading-tight">{title}</span>
        <span
          className={`block text-[11px] leading-snug ${accent ? 'text-primary-foreground/75' : 'text-muted-foreground'}`}
        >
          {sub}
        </span>
      </span>
    </div>
  );
}

function Track({ delay = '0s', vertical = false }: { delay?: string; vertical?: boolean }) {
  return (
    <div
      className={`relative ${vertical ? 'mx-auto h-8 w-px' : 'h-px w-full'} bg-gradient-to-r from-border via-primary/40 to-border`}
      aria-hidden
    >
      <span
        className={`${vertical ? 'mk-packet-y left-1/2 -ml-1' : 'mk-packet-x top-1/2 -mt-1'} absolute h-2 w-2 rounded-full bg-[hsl(var(--mk-amber))] shadow-[0_0_10px_hsl(var(--mk-amber)/0.8)]`}
        style={{ ['--mk-delay' as string]: delay }}
      />
    </div>
  );
}

export function PipelinePreview() {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => setI((n) => (n + 1) % SAMPLE_EVENTS.length), 2800);
    return () => clearInterval(t);
  }, []);
  const shown = [0, 1, 2, 3].map(
    (k) => SAMPLE_EVENTS[(i + SAMPLE_EVENTS.length - k) % SAMPLE_EVENTS.length]!,
  );

  return (
    <PreviewFrame address="acme.techive.app / live" className="w-full">
      <div className="space-y-5 p-4 sm:p-6">
        {/* Desktop: horizontal flow */}
        <div className="hidden grid-cols-[minmax(0,1fr)_minmax(24px,1fr)_minmax(0,1fr)_minmax(24px,1fr)_minmax(0,1fr)] items-center sm:grid">
          <Node stacked icon={Cpu} title="Terminals" sub="4 vendors" />
          <Track />
          <Node stacked icon={Radio} title="Techive" sub="Queue · sign" accent />
          <Track delay="1.4s" />
          <Node stacked icon={Building2} title="HR system" sub="Signed webhook" />
        </div>
        {/* Mobile: vertical flow */}
        <div className="space-y-0 sm:hidden">
          <Node icon={Cpu} title="Terminals" sub="Hikvision · Suprema · ZKTeco · Anviz" />
          <Track vertical />
          <Node icon={Radio} title="Techive" sub="Normalize · queue · sign" accent />
          <Track vertical delay="1.4s" />
          <Node icon={Building2} title="Your HR system" sub="Signed webhook" />
        </div>

        <div className="rounded-xl border border-border bg-background/70">
          <div className="flex items-center justify-between border-b border-border/70 px-3.5 py-2">
            <span className="flex items-center gap-2 text-[11px] font-semibold text-foreground">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60 motion-reduce:hidden" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              Live punch stream
            </span>
            <span className="text-[10px] text-muted-foreground">Sample data</span>
          </div>
          <ul className="divide-y divide-border/50" aria-label="Sample punch events">
            {shown.map((e, k) => (
              <li
                key={`${i}-${k}`}
                className={`grid grid-cols-[auto_1fr_auto] items-center gap-3 px-3.5 py-2 text-[11px] ${
                  k === 0 ? 'animate-in fade-in slide-in-from-top-1 duration-500' : ''
                }`}
              >
                <span className={e.dir === 'IN' ? ok : neutral}>{e.dir}</span>
                <span className="min-w-0 truncate">
                  <span className="font-mono font-medium text-foreground">{e.emp}</span>
                  <span className="text-muted-foreground">
                    {' '}
                    · {e.dev} · {e.vendor}
                  </span>
                </span>
                <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
                  <Check className="h-3 w-3" /> Delivered
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </PreviewFrame>
  );
}

// ---------------------------------------------------------------------------
// Product tour panes
// ---------------------------------------------------------------------------

function MiniSidebar({ active }: { active: string }) {
  const groups: Array<[string, Array<[string, React.ComponentType<{ className?: string }>]>]> = [
    [
      'Core',
      [
        ['Dashboard', Activity],
        ['Live Punch Stream', Radio],
      ],
    ],
    [
      'Device Fleet',
      [
        ['Device Registry', Cpu],
        ['Identity Mappings', Link2],
      ],
    ],
    [
      'Outbound',
      [
        ['Integrations & Outbox', Webhook],
        ['Punch Log Recovery', RotateCcw],
      ],
    ],
    ['Access Control', [['Security', KeyRound]]],
  ];
  return (
    <aside
      className="hidden w-44 shrink-0 border-r border-border/70 bg-muted/30 p-3 lg:block"
      aria-hidden
    >
      {groups.map(([g, items]) => (
        <div key={g} className="mb-3">
          <p className="mb-1 px-2 text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
            {g}
          </p>
          {items.map(([name, Icon]) => (
            <div
              key={name}
              className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-[11px] ${
                name === active
                  ? 'bg-card font-semibold text-foreground shadow-sm'
                  : 'text-muted-foreground'
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {name}
            </div>
          ))}
        </div>
      ))}
    </aside>
  );
}

function Pane({
  active,
  title,
  sub,
  children,
}: {
  active: string;
  title: string;
  sub: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-[340px]">
      <MiniSidebar active={active} />
      <div className="min-w-0 flex-1 p-4 sm:p-5">
        <p className="text-sm font-bold text-foreground">{title}</p>
        <p className="mb-4 text-[11px] text-muted-foreground">{sub}</p>
        {children}
      </div>
    </div>
  );
}

function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-left text-[11px]">
        <thead className="bg-muted/50 text-[10px] uppercase tracking-wide text-muted-foreground">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className="px-3 py-2 font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">
          {rows.map((r, i) => (
            <tr key={i} className="bg-card">
              {r.map((c, j) => (
                <td key={j} className="whitespace-nowrap px-3 py-2 text-foreground">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DevicesPane() {
  const devices = [
    ['Main gate', 'Hikvision', 'Pull', 'Online', '2 min ago'],
    ['Warehouse', 'ZKTeco', 'Push (ADMS)', 'Online', 'just now'],
    ['HQ lobby', 'Suprema', 'Pull', 'Online', '4 min ago'],
    ['Plant B', 'Anviz', 'Pull', 'Offline', '3 h ago'],
  ];
  return (
    <Pane
      active="Device Registry"
      title="Device Registry"
      sub="Every terminal, its vendor, collection mode and health."
    >
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {devices.map(([name, vendor, mode, status, seen]) => (
          <div key={name} className="rounded-lg border border-border bg-card p-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[12px] font-semibold text-foreground">{name}</p>
                <p className="text-[10px] text-muted-foreground">
                  {vendor} · {mode}
                </p>
              </div>
              <span className={status === 'Online' ? ok : warn}>{status}</span>
            </div>
            <p className="mt-2 text-[10px] text-muted-foreground">Last contact {seen}</p>
          </div>
        ))}
      </div>
    </Pane>
  );
}

export function LivePane() {
  return (
    <Pane
      active="Live Punch Stream"
      title="Live Punch Stream"
      sub="Punches as terminals report them, with delivery status."
    >
      <Table
        head={['Time (UTC)', 'Employee', 'Device', 'Type', 'Delivery']}
        rows={[
          [
            '08:02:14',
            <span key="e" className="font-mono">
              EMP-1042
            </span>,
            'Main gate',
            <span key="t" className={ok}>
              IN
            </span>,
            <span key="d" className={ok}>
              Delivered
            </span>,
          ],
          [
            '08:01:57',
            <span key="e" className="font-mono">
              EMP-0317
            </span>,
            'Warehouse',
            <span key="t" className={ok}>
              IN
            </span>,
            <span key="d" className={ok}>
              Delivered
            </span>,
          ],
          [
            '08:01:31',
            <span key="e" className="font-mono">
              EMP-2208
            </span>,
            'HQ lobby',
            <span key="t" className={neutral}>
              OUT
            </span>,
            <span key="d" className={warn}>
              Retrying
            </span>,
          ],
          [
            '08:00:48',
            <span key="e" className="font-mono">
              EMP-0951
            </span>,
            'Plant B',
            <span key="t" className={ok}>
              IN
            </span>,
            <span key="d" className={ok}>
              Delivered
            </span>,
          ],
        ]}
      />
    </Pane>
  );
}

export function IntegrationsPane() {
  return (
    <Pane
      active="Integrations & Outbox"
      title="Integrations & Outbox"
      sub="Where punches go, how they are signed, and every delivery attempt."
    >
      <div className="mb-3 rounded-lg border border-border bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[12px] font-semibold text-foreground">HR system (production)</p>
            <p className="truncate font-mono text-[10px] text-muted-foreground">
              https://hr.example.com/webhooks/attendance
            </p>
          </div>
          <span className="flex gap-1.5">
            <span className={neutral}>Ed25519</span>
            <span className={ok}>Active</span>
          </span>
        </div>
      </div>
      <Table
        head={['Event', 'Attempt', 'Response', 'Status']}
        rows={[
          [
            <span key="a" className="font-mono">
              evt_8f21…
            </span>,
            '1',
            '200 OK · 84 ms',
            <span key="s" className={ok}>
              Delivered
            </span>,
          ],
          [
            <span key="a" className="font-mono">
              evt_8f20…
            </span>,
            '3',
            '200 OK · 112 ms',
            <span key="s" className={ok}>
              Delivered
            </span>,
          ],
          [
            <span key="a" className="font-mono">
              evt_8f1f…
            </span>,
            '2',
            '503 · retry in 2 m',
            <span key="s" className={warn}>
              Retrying
            </span>,
          ],
        ]}
      />
    </Pane>
  );
}

export function RecoveryPane() {
  return (
    <Pane
      active="Punch Log Recovery"
      title="Punch Log Recovery"
      sub="Find punches that failed to deliver and send them again."
    >
      <div className="mb-3 grid grid-cols-3 gap-2">
        {[
          ['Delivered', '12,480', ok],
          ['Retrying', '3', warn],
          ['Failed', '2', bad],
        ].map(([k, v, c]) => (
          <div key={k} className="rounded-lg border border-border bg-card p-2.5">
            <p className="text-[10px] text-muted-foreground">{k}</p>
            <p className="text-base font-bold text-foreground">{v}</p>
            <span className={`${c} mt-1`}>sample</span>
          </div>
        ))}
      </div>
      <Table
        head={['Employee', 'Punch time', 'Last error', '']}
        rows={[
          [
            <span key="e" className="font-mono">
              EMP-0412
            </span>,
            'Mon 07:58',
            'Timeout after 10 s',
            <span
              key="b"
              className="rounded-md bg-primary px-2 py-1 text-[10px] font-semibold text-primary-foreground"
            >
              Resend
            </span>,
          ],
          [
            <span key="e" className="font-mono">
              EMP-1733
            </span>,
            'Mon 07:59',
            '401 from receiver',
            <span
              key="b"
              className="rounded-md bg-primary px-2 py-1 text-[10px] font-semibold text-primary-foreground"
            >
              Resend
            </span>,
          ],
        ]}
      />
    </Pane>
  );
}

export function SecurityPane() {
  return (
    <Pane
      active="Security"
      title="Security"
      sub="Who must use two-step sign-in, and what each role may do."
    >
      <div className="mb-3 space-y-2">
        {[
          ['Optional', 'Members choose for themselves', false],
          ['Required for administrators', 'Anyone who manages users, roles or billing', true],
          ['Required for everyone', 'Every member of this workspace', false],
        ].map(([t, d, on]) => (
          <div
            key={t as string}
            className={`flex items-start gap-2.5 rounded-lg border p-2.5 ${on ? 'border-primary/50 bg-primary/5' : 'border-border bg-card'}`}
          >
            <span
              className={`mt-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full border ${on ? 'border-primary' : 'border-border'}`}
            >
              {on && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
            </span>
            <span>
              <span className="block text-[11px] font-semibold text-foreground">{t}</span>
              <span className="block text-[10px] text-muted-foreground">{d}</span>
            </span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {['users.edit', 'roles.assign_permissions', 'security.reset_mfa', 'integrations.edit'].map(
          (p) => (
            <span key={p} className={`${neutral} font-mono`}>
              <ShieldCheck className="h-3 w-3" /> {p}
            </span>
          ),
        )}
        <span className={ok}>
          <BadgeCheck className="h-3 w-3" /> Two-step on
        </span>
      </div>
    </Pane>
  );
}
