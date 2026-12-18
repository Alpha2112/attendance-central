'use client';

/**
 * "The journey of a punch": a scroll-driven story. On large screens the visual
 * stays pinned while the steps scroll past and it changes scene to match the
 * step in view; on small screens each step carries its own visual inline.
 * Every scene shows something the product really does, with sample data.
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock3,
  Cpu,
  Database,
  FileSpreadsheet,
  Fingerprint,
  Link2,
  RotateCcw,
  Signature,
} from 'lucide-react';
import { Tilt, prefersReducedMotion } from './motion';

type Step = {
  icon: React.ComponentType<{ className?: string }>;
  kicker: string;
  title: string;
  body: string;
  Scene: React.ComponentType;
};

const STEPS: Step[] = [
  {
    icon: Fingerprint,
    kicker: 'Capture',
    title: 'A terminal records the punch',
    body: 'Terminals are collected on demand, on a schedule, or by ZKTeco push. The time the terminal reported is kept exactly as read, in UTC.',
    Scene: CaptureScene,
  },
  {
    icon: Link2,
    kicker: 'Match',
    title: 'It is linked to the right employee',
    body: 'Each terminal user is mapped to the employee ID your HR system already knows, one at a time or with a CSV import.',
    Scene: MatchScene,
  },
  {
    icon: Database,
    kicker: 'Queue',
    title: 'It is saved before it is sent',
    body: 'The punch and its delivery job are written to the database together, so a restart or a receiver outage never loses it.',
    Scene: QueueScene,
  },
  {
    icon: Signature,
    kicker: 'Deliver',
    title: 'It arrives signed',
    body: 'Your HR system receives a webhook signed with HMAC-SHA256 or Ed25519 over the timestamp and body, with an event ID it can use to ignore duplicates.',
    Scene: SignScene,
  },
  {
    icon: RotateCcw,
    kicker: 'Recover',
    title: 'If it fails, it is retried and kept',
    body: 'Failed attempts retry with exponential backoff up to the integration’s limit. Anything still undelivered waits on the Recovery page for you to resend.',
    Scene: RecoverScene,
  },
];

export function Journey() {
  const [active, setActive] = useState(0);
  const stepRefs = useRef<Array<HTMLLIElement | null>>([]);

  useEffect(() => {
    const root = document.getElementById('mk-scroll');
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.index));
        }
      },
      { root, rootMargin: '-45% 0px -45% 0px' },
    );
    stepRefs.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);

  const goTo = (i: number) =>
    stepRefs.current[i]?.scrollIntoView({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });

  return (
    <div className="mt-14 grid gap-10 lg:mt-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:gap-16">
      <ol className="relative">
        {STEPS.map((s, i) => (
          <li
            key={s.kicker}
            ref={(el) => {
              stepRefs.current[i] = el;
            }}
            data-index={i}
            className="mk-reveal flex flex-col justify-center py-6 lg:min-h-[64vh] lg:py-0"
          >
            <div
              className={`transition-opacity duration-500 ${
                active === i ? 'lg:opacity-100' : 'lg:opacity-40'
              }`}
            >
              <div className="flex items-center gap-3">
                <span
                  className={`inline-flex h-10 w-10 items-center justify-center rounded-xl transition-colors duration-500 ${
                    active === i
                      ? 'bg-primary text-primary-foreground shadow-md'
                      : 'bg-primary/10 text-primary'
                  }`}
                >
                  <s.icon className="h-5 w-5" />
                </span>
                <span className="text-xs font-semibold uppercase tracking-[0.16em] text-[hsl(var(--mk-clay))]">
                  {String(i + 1).padStart(2, '0')} · {s.kicker}
                </span>
              </div>
              <h3 className="mk-display mt-4 text-[28px] leading-tight text-foreground sm:text-[32px]">
                {s.title}
              </h3>
              <p className="mt-3 max-w-md text-pretty text-base leading-relaxed text-muted-foreground">
                {s.body}
              </p>
            </div>
            <div className="mt-6 lg:hidden">
              <s.Scene />
            </div>
          </li>
        ))}
      </ol>

      <div className="hidden lg:block">
        <div className="sticky top-[max(6rem,calc(50vh-15rem))]">
          <div className="mb-5 flex items-center gap-2" aria-label="Jump to a step">
            {STEPS.map((s, i) => (
              <button
                key={s.kicker}
                type="button"
                onClick={() => goTo(i)}
                aria-label={`Step ${i + 1}: ${s.title}`}
                aria-current={active === i ? 'step' : undefined}
                className="group flex items-center gap-2 rounded-full px-1 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  className={`h-1.5 rounded-full transition-all duration-500 ${
                    active === i
                      ? 'w-10 bg-primary'
                      : i < active
                        ? 'w-5 bg-primary/40'
                        : 'w-5 bg-border group-hover:bg-muted-foreground/40'
                  }`}
                />
              </button>
            ))}
            <span className="ml-auto text-xs font-medium text-muted-foreground">
              {STEPS[active]!.kicker}
            </span>
          </div>
          <Tilt max={5} className="relative h-[340px] rounded-3xl">
            {STEPS.map((s, i) => (
              <div
                key={s.kicker}
                className="mk-scene absolute inset-0"
                data-state={i === active ? 'on' : i < active ? 'after' : 'before'}
                aria-hidden={i !== active}
              >
                <s.Scene />
              </div>
            ))}
          </Tilt>
          <p className="mt-4 text-xs text-muted-foreground">Sample data.</p>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Scenes
// ---------------------------------------------------------------------------

function SceneCard({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  children: React.ReactNode;
}) {
  return (
    <div className="mk-frame flex h-full min-h-[260px] flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b border-border/70 bg-muted/40 px-4 py-2.5">
        <Icon className="h-4 w-4 text-primary" />
        <span className="text-xs font-semibold text-foreground">{title}</span>
      </div>
      <div className="relative flex-1 p-4 sm:p-5">{children}</div>
    </div>
  );
}

function CaptureScene() {
  return (
    <SceneCard title="Collected from Main gate · ZKTeco" icon={Cpu}>
      <div className="grid h-full grid-cols-1 items-center gap-4 sm:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)]">
        <div className="mx-auto w-full max-w-[120px] rounded-[18px] sm:max-w-[150px] bg-gradient-to-b from-[hsl(24_14%_22%)] to-[hsl(24_16%_10%)] p-2.5 shadow-xl">
          <div className="relative flex aspect-[4/5] flex-col items-center justify-center gap-2 overflow-hidden rounded-xl bg-gradient-to-b from-[hsl(var(--mk-ink))] to-[hsl(160_40%_6%)]">
            <div className="mk-scan absolute inset-x-3 h-px bg-[hsl(var(--mk-amber))] shadow-[0_0_12px_2px_hsl(var(--mk-amber)/0.7)]" />
            <Fingerprint className="h-10 w-10 text-[hsl(var(--mk-amber))]" strokeWidth={1.3} />
            <span className="font-mono text-xs text-white/90">08:02:14</span>
          </div>
        </div>
        <pre className="overflow-x-auto rounded-xl border border-border bg-background p-3 font-mono text-[10.5px] leading-relaxed text-foreground/85 sm:text-[11px]">
          <code>
            {'{\n  "vendor": '}
            <span className="text-primary">&quot;ZKTECO&quot;</span>
            {',\n  "deviceSerialNumber": '}
            <span className="text-primary">&quot;ZK-MAIN-01&quot;</span>
            {',\n  "punchType": '}
            <span className="text-primary">&quot;IN&quot;</span>
            {',\n  "verificationType": '}
            <span className="text-primary">&quot;FINGERPRINT&quot;</span>
            {',\n  "punchTimeUtc": '}
            <span className="text-[hsl(var(--mk-clay))]">&quot;2026-12-17T05:02:14Z&quot;</span>
            {'\n}'}
          </code>
        </pre>
      </div>
    </SceneCard>
  );
}

function MatchScene() {
  const rows = [
    ['0087', 'EMP-0087', 'Daniel M.'],
    ['0142', 'EMP-0142', 'Selam T.'],
    ['0213', 'EMP-0213', 'Hana G.'],
  ];
  return (
    <SceneCard title="Employee mapping" icon={Link2}>
      <div className="overflow-hidden rounded-xl border border-border">
        <div className="grid grid-cols-3 bg-muted/50 px-3 py-2 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">
          <span>Terminal user</span>
          <span>Employee ID</span>
          <span>Name</span>
        </div>
        {rows.map(([u, e, n]) => (
          <div
            key={u}
            className={`grid grid-cols-3 items-center border-t border-border/60 px-3 py-2.5 text-xs ${
              u === '0142' ? 'bg-primary/[0.07]' : ''
            }`}
          >
            <span className="font-mono text-muted-foreground">{u}</span>
            <span className="flex items-center gap-1.5 font-mono font-semibold text-foreground">
              {u === '0142' && <Check className="h-3.5 w-3.5 text-emerald-600" />}
              {e}
            </span>
            <span className="truncate text-foreground">{n}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1">
          <FileSpreadsheet className="h-3.5 w-3.5 text-primary" /> Bulk import from CSV
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1">
          Validated before import
        </span>
      </div>
    </SceneCard>
  );
}

function QueueScene() {
  const rows = [
    ['evt_8f21…', 'EMP-0142 · IN', 'Queued', 'amber'],
    ['evt_8f1c…', 'EMP-0087 · IN', 'Delivered', 'green'],
    ['evt_8f0a…', 'EMP-0213 · IN', 'Delivered', 'green'],
  ] as const;
  return (
    <SceneCard title="Delivery queue" icon={Database}>
      <p className="text-xs text-muted-foreground">Written in the same transaction as the punch:</p>
      <ul className="mt-3 space-y-2">
        {rows.map(([id, what, st, c], k) => (
          <li
            key={id}
            className="grid grid-cols-[auto_1fr_auto] items-center gap-3 rounded-xl border border-border bg-background px-3 py-2.5 text-xs"
            style={{ opacity: 1 - k * 0.15 }}
          >
            <span className="font-mono text-muted-foreground">{id}</span>
            <span className="truncate font-medium text-foreground">{what}</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                c === 'amber'
                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {st}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-4 flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Clock3 className="h-3.5 w-3.5" /> Delivered at least once; receivers drop repeats by event
        ID.
      </p>
    </SceneCard>
  );
}

function SignScene() {
  const [alg, setAlg] = useState<'ED25519' | 'HMAC-SHA256'>('ED25519');
  return (
    <SceneCard title="Webhook to your HR system" icon={Signature}>
      <div className="flex gap-1 rounded-lg border border-border bg-muted/40 p-1 text-[11px] font-semibold">
        {(['ED25519', 'HMAC-SHA256'] as const).map((a) => (
          <button
            key={a}
            type="button"
            aria-pressed={alg === a}
            onClick={() => setAlg(a)}
            className={`flex-1 rounded-md px-2 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              alg === a
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {a === 'ED25519' ? 'Ed25519' : 'HMAC-SHA256'}
          </button>
        ))}
      </div>
      <pre className="mt-3 overflow-x-auto rounded-xl border border-border bg-background p-3 font-mono text-[10.5px] leading-relaxed text-foreground/85 sm:text-[11px]">
        <code>
          <span className="text-muted-foreground">POST /webhooks/attendance</span>
          {'\n'}X-Attendance-Event-Id: <span className="text-primary">evt_8f21…</span>
          {'\n'}X-Attendance-Attempt: <span className="text-primary">1</span>
          {'\n'}X-Attendance-Timestamp: <span className="text-primary">1797462134</span>
          {'\n'}X-Attendance-Signature-Algorithm:{' '}
          <span className="text-primary">{alg === 'ED25519' ? 'ED25519' : 'HMAC_SHA256'}</span>
          {'\n'}X-Attendance-Signature:{' '}
          <span key={alg} className="text-[hsl(var(--mk-clay))] animate-in fade-in duration-300">
            {alg === 'ED25519' ? 'ed25519=Mq3v…' : 'sha256=9c4e…'}
          </span>
          {'\n\n'}
          <span className="text-muted-foreground">{'// signed: `${timestamp}.${rawBody}`'}</span>
        </code>
      </pre>
    </SceneCard>
  );
}

function RecoverScene() {
  const attempts = [
    ['Attempt 1', '503 Service Unavailable', 'retry'],
    ['Attempt 2', 'Timed out', 'retry'],
    ['Attempt 3', '200 OK', 'ok'],
  ] as const;
  return (
    <SceneCard title="Recovery" icon={RotateCcw}>
      <ol className="relative space-y-2.5 border-l border-dashed border-border pl-4">
        {attempts.map(([a, r, s]) => (
          <li key={a} className="relative">
            <span
              className={`absolute -left-[21px] top-2.5 h-2.5 w-2.5 rounded-full ring-4 ring-card ${
                s === 'ok' ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
            <div className="flex items-center justify-between rounded-xl border border-border bg-background px-3 py-2 text-xs">
              <span className="font-medium text-foreground">{a}</span>
              <span
                className={
                  s === 'ok'
                    ? 'font-semibold text-emerald-700 dark:text-emerald-300'
                    : 'text-amber-700 dark:text-amber-300'
                }
              >
                {r}
              </span>
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-4 flex items-center justify-between rounded-xl border border-dashed border-[hsl(var(--mk-clay)/0.5)] bg-[hsl(var(--mk-clay)/0.06)] px-3 py-2.5 text-xs">
        <span className="text-foreground">Still failing after the retry limit? It stays here.</span>
        <span className="rounded-md bg-primary px-2.5 py-1 font-semibold text-primary-foreground">
          Resend
        </span>
      </div>
    </SceneCard>
  );
}
