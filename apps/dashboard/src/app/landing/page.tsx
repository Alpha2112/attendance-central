'use client';

/**
 * Public homepage (landing host: the apex / www domain).
 *
 * Warm, immersive and honest: every section shows something the platform
 * actually does. Depth and motion are CSS-only (perspective, pointer tilt,
 * scroll-linked custom properties); all of it turns off for reduced motion.
 * Previews are built from the real screens and filled with fictional sample
 * data, never a real organization's records.
 */

import React, { useCallback, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowRight,
  BellRing,
  Building2,
  Cpu,
  FileSpreadsheet,
  Fingerprint,
  KeyRound,
  Layers,
  LockKeyhole,
  LogIn,
  MailCheck,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Signature,
  UserCog,
  Users,
  Webhook,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  BrandMark,
  NAV,
  PublicShell,
  SiteFooter,
  SiteHeader,
  scrollToSection,
  useActiveSection,
  useReveal,
} from '@/components/marketing/site-chrome';
import {
  DevicesPane,
  IntegrationsPane,
  LivePane,
  PreviewFrame,
  RecoveryPane,
  SecurityPane,
} from '@/components/marketing/product-previews';
import { HeroScene, SAMPLE_PUNCHES } from '@/components/marketing/hero-scene';
import { Journey } from '@/components/marketing/journey';
import { Tilt, usePointerVars, useScrollProgress, useTicker } from '@/components/marketing/motion';

const SECTION_IDS = NAV.map((n) => n.id);
const delay = (ms: number) => ({ ['--mk-delay' as string]: `${ms}ms` }) as React.CSSProperties;

export default function LandingPage() {
  const scrollRef = useRef<HTMLDivElement>(null);
  useReveal(scrollRef);
  const active = useActiveSection(SECTION_IDS, scrollRef);

  return (
    <PublicShell scrollRef={scrollRef}>
      <SiteHeader activeId={active} />
      <main id="main">
        <Hero />
        <VendorMarquee />
        <ProductTour />
        <HowItWorks />
        <Features />
        <Security />
        <GetStarted />
        <FinalCta />
      </main>
      <SiteFooter />
    </PublicShell>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

function Eyebrow({
  children,
  tone = 'primary',
}: {
  children: React.ReactNode;
  tone?: 'primary' | 'amber';
}) {
  return (
    <p
      className={`inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] ${
        tone === 'amber' ? 'text-[hsl(var(--mk-amber))]' : 'text-[hsl(var(--mk-clay))]'
      }`}
    >
      <span className="h-px w-6 bg-current opacity-60" aria-hidden />
      {children}
    </p>
  );
}

function SectionHead({
  eyebrow,
  title,
  body,
  center = false,
}: {
  eyebrow: string;
  title: React.ReactNode;
  body?: string;
  center?: boolean;
}) {
  return (
    <div className={`mk-reveal max-w-2xl ${center ? 'mx-auto text-center' : ''}`}>
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 className="mk-display mt-4 text-balance text-[34px] leading-[1.08] text-foreground sm:text-[46px]">
        {title}
      </h2>
      {body && (
        <p className="mt-5 text-pretty text-base leading-relaxed text-muted-foreground sm:text-lg">
          {body}
        </p>
      )}
    </div>
  );
}

const primaryBtn =
  'group relative inline-flex h-12 items-center justify-center gap-2 overflow-hidden rounded-full bg-primary px-6 text-sm font-semibold text-primary-foreground shadow-[0_10px_30px_-10px_hsl(var(--primary)/0.7)] transition-all duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_40px_-12px_hsl(var(--primary)/0.8)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:hover:translate-y-0';
const ghostBtn =
  'inline-flex h-12 items-center justify-center gap-2 rounded-full border border-border bg-card/70 px-6 text-sm font-semibold text-foreground shadow-sm backdrop-blur transition-all duration-300 hover:-translate-y-0.5 hover:border-foreground/20 hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:hover:translate-y-0';

function Shine() {
  return (
    <span
      className="pointer-events-none absolute inset-y-0 -left-1/2 w-1/2 -skew-x-12 bg-gradient-to-r from-transparent via-white/25 to-transparent transition-transform duration-700 group-hover:translate-x-[300%] motion-reduce:hidden"
      aria-hidden
    />
  );
}

// ---------------------------------------------------------------------------
// Hero
// ---------------------------------------------------------------------------

function Hero() {
  const ref = useRef<HTMLElement>(null);
  usePointerVars(ref);

  return (
    <section ref={ref} className="relative isolate overflow-hidden">
      <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden" aria-hidden>
        <div className="mk-aurora" />
        <div className="mk-grain absolute inset-0 opacity-60" />
        <div className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-b from-transparent to-background" />
      </div>

      <div className="mx-auto grid max-w-6xl items-center gap-14 px-5 pb-20 pt-12 sm:px-6 md:pt-16 lg:grid-cols-[1.02fr_1fr] lg:gap-10 lg:pb-28 lg:pt-20">
        <div>
          <div className="mk-reveal inline-flex items-center gap-2 rounded-full border border-border/80 bg-card/70 py-1 pl-1 pr-3 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Fingerprint className="h-3.5 w-3.5" />
            </span>
            Biometric attendance, delivered with care
          </div>
          <h1
            className="mk-reveal mk-display mt-7 text-balance text-[44px] leading-[1.02] text-foreground sm:text-6xl lg:text-[60px]"
            style={delay(60)}
          >
            Every punch, from every terminal,{' '}
            <em className="mk-text-warm not-italic sm:italic">safely home</em> in your HR system.
          </h1>
          <p
            className="mk-reveal mt-7 max-w-xl text-pretty text-lg leading-relaxed text-muted-foreground"
            style={delay(140)}
          >
            Techive Attendance collects clock-ins from Hikvision, Suprema, ZKTeco and Anviz
            terminals, matches them to your employees, and delivers each one to your HR or payroll
            system as a signed webhook. If a delivery fails, it retries — and you can resend
            anything it missed.
          </p>
          <div className="mk-reveal mt-9 flex flex-col gap-3 sm:flex-row" style={delay(220)}>
            <Link href="/register" className={primaryBtn}>
              <Shine />
              Register your organization
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </Link>
            <a
              href="#how"
              onClick={(e) => scrollToSection('how') && e.preventDefault()}
              className={ghostBtn}
            >
              Follow a punch
              <span aria-hidden className="text-muted-foreground">
                ↓
              </span>
            </a>
          </div>
          <ul
            className="mk-reveal mt-9 grid max-w-lg grid-cols-1 gap-3 text-[13px] text-muted-foreground sm:grid-cols-3"
            style={delay(300)}
          >
            {[
              [Building2, 'Your own workspace'],
              [Signature, 'Signed delivery'],
              [RotateCcw, 'Nothing silently lost'],
            ].map(([Icon, t]) => {
              const I = Icon as React.ComponentType<{ className?: string }>;
              return (
                <li key={t as string} className="flex items-center gap-2">
                  <I className="h-4 w-4 text-primary" /> {t as string}
                </li>
              );
            })}
          </ul>
        </div>

        <div className="mk-reveal" style={delay(180)}>
          <HeroScene />
        </div>
      </div>
    </section>
  );
}

function VendorMarquee() {
  const items = [
    ['Hikvision', 'collected by pull'],
    ['Suprema', 'collected by pull'],
    ['ZKTeco', 'push or pull'],
    ['Anviz', 'collected by pull'],
  ];
  const row = (hidden: boolean) => (
    <ul className="flex shrink-0 items-center gap-12 pr-12" aria-hidden={hidden || undefined}>
      {items.map(([v, m]) => (
        <li key={v} className="flex items-baseline gap-3 whitespace-nowrap">
          <span className="mk-display text-2xl text-foreground/80">{v}</span>
          <span className="text-xs text-muted-foreground">{m}</span>
          <span className="ml-9 text-[hsl(var(--mk-amber))]" aria-hidden>
            ✦
          </span>
        </li>
      ))}
    </ul>
  );
  return (
    <section
      aria-label="Supported terminals"
      className="mk-marquee-wrap relative overflow-hidden border-y border-border/70 bg-[hsl(var(--mk-cream)/0.6)] py-6 [mask-image:linear-gradient(90deg,transparent,black_12%,black_88%,transparent)]"
    >
      <div className="mk-marquee flex w-max">
        {row(false)}
        {row(true)}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Product tour (interactive, tilting window)
// ---------------------------------------------------------------------------

const TOUR = [
  {
    id: 'live',
    label: 'Live punches',
    icon: Fingerprint,
    title: 'See punches the moment terminals report them',
    body: 'A live stream of every clock-in and clock-out, with the delivery status of each one beside it.',
    pane: LivePane,
    address: 'acme.techive.app / live',
  },
  {
    id: 'devices',
    label: 'Devices',
    icon: Cpu,
    title: 'One registry for a mixed fleet',
    body: 'Register terminals from different vendors, collect by pull or by ZKTeco push, and see which ones have gone quiet.',
    pane: DevicesPane,
    address: 'acme.techive.app / devices',
  },
  {
    id: 'integrations',
    label: 'Integrations',
    icon: Webhook,
    title: 'Deliver to your HR system, signed',
    body: 'Point an integration at your endpoint, choose HMAC-SHA256 or Ed25519 signing, and inspect every delivery attempt.',
    pane: IntegrationsPane,
    address: 'acme.techive.app / integrations',
  },
  {
    id: 'recovery',
    label: 'Recovery',
    icon: RotateCcw,
    title: 'Find what failed, and send it again',
    body: 'When a receiver was down or rejected a request, find those punches and resend them. Nothing is silently dropped.',
    pane: RecoveryPane,
    address: 'acme.techive.app / recovery',
  },
  {
    id: 'security',
    label: 'Security',
    icon: KeyRound,
    title: 'Decide who must use two-step sign-in',
    body: 'Set the workspace policy, see who has it on, and give each role only the permissions it needs.',
    pane: SecurityPane,
    address: 'acme.techive.app / security',
  },
] as const;

function ProductTour() {
  const [tab, setTab] = useState(0);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const current = TOUR[tab]!;
  const Pane = current.pane;

  const onKey = useCallback((e: React.KeyboardEvent) => {
    const map: Record<string, number> = {
      ArrowRight: 1,
      ArrowDown: 1,
      ArrowLeft: -1,
      ArrowUp: -1,
      Home: -99,
      End: 99,
    };
    const dir = map[e.key];
    if (!dir) return;
    e.preventDefault();
    setTab((t) => {
      const n =
        dir === -99 ? 0 : dir === 99 ? TOUR.length - 1 : (t + dir + TOUR.length) % TOUR.length;
      refs.current[n]?.focus();
      return n;
    });
  }, []);

  return (
    <section id="product" className="relative scroll-mt-16 overflow-x-clip py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-5 sm:px-6">
        <SectionHead
          eyebrow="Inside your workspace"
          title={
            <>
              Built for the people who keep <span className="italic">attendance running</span>
            </>
          }
          body="Each organization gets its own workspace at its own address. Step inside — these mirror the screens your team will use."
        />

        <div className="mt-12 grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,0.75fr)_minmax(0,1.6fr)] lg:items-center">
          <div className="min-w-0">
            <div
              role="tablist"
              aria-label="Product areas"
              onKeyDown={onKey}
              className="mk-reveal -mx-5 flex gap-2 overflow-x-auto px-5 pb-1 [scrollbar-width:none] lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0"
            >
              {TOUR.map((t, i) => (
                <button
                  key={t.id}
                  ref={(el) => {
                    refs.current[i] = el;
                  }}
                  role="tab"
                  id={`tour-tab-${t.id}`}
                  aria-selected={tab === i}
                  aria-controls="tour-panel"
                  tabIndex={tab === i ? 0 : -1}
                  onClick={() => setTab(i)}
                  className={`group relative flex shrink-0 items-start gap-3 rounded-2xl border px-4 py-3 text-left transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:py-4 ${
                    tab === i
                      ? 'border-border bg-card shadow-[0_12px_30px_-16px_hsl(var(--mk-ink)/0.35)]'
                      : 'border-transparent hover:bg-card/60'
                  }`}
                >
                  <span
                    className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                      tab === i
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-primary/10 text-primary'
                    }`}
                  >
                    <t.icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-foreground">{t.label}</span>
                    <span
                      className={`hidden overflow-hidden text-[13px] leading-relaxed text-muted-foreground transition-all duration-500 lg:block ${
                        tab === i ? 'mt-1 max-h-24 opacity-100' : 'max-h-0 opacity-0'
                      }`}
                    >
                      {t.title}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="mk-reveal relative min-w-0" style={delay(120)}>
            {/* depth: warm glow + two ghost cards behind the window */}
            <div
              className="pointer-events-none absolute -inset-8 -z-10 rounded-[40px] bg-[radial-gradient(60%_60%_at_60%_40%,hsl(var(--mk-amber)/0.18),transparent_70%)]"
              aria-hidden
            />
            <div
              className="pointer-events-none absolute inset-x-6 -bottom-4 top-6 -z-10 rounded-2xl border border-border/60 bg-card/60"
              aria-hidden
            />
            <div
              className="pointer-events-none absolute inset-x-12 -bottom-8 top-12 -z-20 rounded-2xl border border-border/40 bg-card/30"
              aria-hidden
            />
            <Tilt max={5} className="rounded-2xl">
              <div
                role="tabpanel"
                id="tour-panel"
                aria-labelledby={`tour-tab-${current.id}`}
                key={current.id}
                className="animate-in fade-in zoom-in-[0.985] duration-500"
              >
                <PreviewFrame address={current.address}>
                  <Pane />
                </PreviewFrame>
              </div>
            </Tilt>
            <div key={`${current.id}-c`} className="mt-6 animate-in fade-in duration-500 lg:hidden">
              <h3 className="mk-display text-2xl text-foreground">{current.title}</h3>
              <p className="mt-2 text-base leading-relaxed text-muted-foreground">{current.body}</p>
            </div>
            <p className="mt-4 hidden text-sm leading-relaxed text-muted-foreground lg:block">
              {current.body} <span className="text-xs opacity-80">Mirrors the real screen, with sample data.</span>
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// How it works: the journey of a punch (sticky, scroll-driven)
// ---------------------------------------------------------------------------

function HowItWorks() {
  return (
    <section
      id="how"
      className="relative scroll-mt-16 border-t border-border/70 bg-[hsl(var(--mk-cream)/0.45)] py-24 sm:py-32"
    >
      <div className="mx-auto max-w-6xl px-5 sm:px-6">
        <SectionHead
          eyebrow="How it works"
          title={
            <>
              Follow one punch, from the wall <span className="italic">to the payroll run</span>
            </>
          }
          body="Five things happen to every clock-in. Scroll to watch them."
        />
        <Journey />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Features (bento, tilting spotlight cards with live details)
// ---------------------------------------------------------------------------

function FeatureCard({
  icon: Icon,
  title,
  body,
  className = '',
  children,
  d = 0,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  body: string;
  className?: string;
  children?: React.ReactNode;
  d?: number;
}) {
  return (
    <div className={`mk-reveal ${className}`} style={delay(d)}>
      <Tilt
        max={4}
        className="group h-full overflow-hidden rounded-3xl border border-border bg-card p-6 shadow-[0_1px_0_hsl(0_0%_100%/0.6)_inset,0_20px_40px_-30px_hsl(var(--mk-ink)/0.35)] transition-shadow duration-500 hover:shadow-[0_30px_60px_-30px_hsl(var(--mk-ink)/0.45)] sm:p-7"
      >
        <span className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/15 to-[hsl(var(--mk-amber)/0.18)] text-primary transition-transform duration-500 group-hover:scale-110 group-hover:-rotate-6 motion-reduce:group-hover:transform-none">
          <Icon className="h-5 w-5" />
        </span>
        <h3 className="mt-5 text-lg font-semibold tracking-tight text-foreground">{title}</h3>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
        {children}
      </Tilt>
    </div>
  );
}

function LiveMini() {
  const i = useTicker(SAMPLE_PUNCHES.length, 2400);
  const rows = [0, 1, 2].map(
    (k) => SAMPLE_PUNCHES[(i - k + SAMPLE_PUNCHES.length) % SAMPLE_PUNCHES.length]!,
  );
  return (
    <ul className="mt-6 space-y-2" aria-label="Sample punches">
      {rows.map((e, k) => (
        <li
          key={`${i}-${k}`}
          className={`flex items-center justify-between gap-3 rounded-xl border border-border bg-background/80 px-3 py-2 text-xs ${
            k === 0 ? 'animate-in fade-in slide-in-from-top-2 duration-700' : ''
          }`}
          style={{ opacity: 1 - k * 0.2 }}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="rounded-full bg-emerald-500/15 px-1.5 py-px text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
              {e.dir}
            </span>
            <span className="truncate font-medium text-foreground">{e.name}</span>
            <span className="hidden truncate text-muted-foreground sm:inline">· {e.dev}</span>
          </span>
          <span className="font-mono text-muted-foreground">{e.time}</span>
        </li>
      ))}
    </ul>
  );
}

function FleetMini() {
  const [hover, setHover] = useState<string | null>(null);
  const vendors = [
    ['Hikvision', 'Pull'],
    ['Suprema', 'Pull'],
    ['ZKTeco', 'Push · pull'],
    ['Anviz', 'Pull'],
  ];
  return (
    <ul className="mt-6 grid grid-cols-2 gap-2">
      {vendors.map(([v, m]) => (
        <li
          key={v}
          onMouseEnter={() => setHover(v!)}
          onMouseLeave={() => setHover(null)}
          className={`rounded-xl border px-3 py-2 text-xs transition-all duration-300 ${
            hover === v
              ? 'border-primary/40 bg-primary/[0.06] -translate-y-0.5'
              : 'border-border bg-background/80'
          }`}
        >
          <span className="block font-semibold text-foreground">{v}</span>
          <span className="text-muted-foreground">{m}</span>
        </li>
      ))}
    </ul>
  );
}

function HealthMini() {
  return (
    <div className="mt-6 space-y-2 text-xs">
      <div className="flex items-center justify-between rounded-xl border border-border bg-background/80 px-3 py-2">
        <span className="flex items-center gap-2 text-foreground">
          <Wifi className="h-3.5 w-3.5 text-emerald-600" /> Main gate
        </span>
        <span className="text-emerald-700 dark:text-emerald-300">Online</span>
      </div>
      <div className="flex items-center justify-between rounded-xl border border-[hsl(var(--mk-clay)/0.4)] bg-[hsl(var(--mk-clay)/0.06)] px-3 py-2">
        <span className="flex items-center gap-2 text-foreground">
          <WifiOff className="h-3.5 w-3.5 text-[hsl(var(--mk-clay))]" /> Plant B
        </span>
        <span className="text-[hsl(var(--mk-clay))]">Offline</span>
      </div>
    </div>
  );
}

function Features() {
  return (
    <section id="features" className="relative scroll-mt-16 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-5 sm:px-6">
        <SectionHead
          eyebrow="Features"
          title={
            <>
              Everything between the terminal <span className="italic">and the paycheck</span>
            </>
          }
          body="Collection, matching, delivery and recovery in one calm place, so attendance data arrives complete."
        />
        <div className="mt-14 grid grid-cols-1 gap-5 md:grid-cols-6">
          <FeatureCard
            className="md:col-span-4"
            icon={Activity}
            title="A live view of every clock-in"
            body="Punches appear as terminals report them, with the employee, the device and the delivery status side by side."
          >
            <LiveMini />
          </FeatureCard>
          <FeatureCard
            className="md:col-span-2"
            icon={Cpu}
            title="Mixed fleets, one place"
            body="Hikvision, Suprema, ZKTeco and Anviz terminals side by side."
            d={80}
          >
            <FleetMini />
          </FeatureCard>
          <FeatureCard
            className="md:col-span-2"
            icon={RefreshCw}
            title="Manual and automatic sync"
            body="Collection runs on its own schedule. When you need it now, run a guided sync from a terminal and watch each stage."
          />
          <FeatureCard
            className="md:col-span-2"
            icon={FileSpreadsheet}
            title="Employee matching"
            body="Link each terminal user to the employee ID your HR system knows, one by one or with a validated CSV import."
            d={80}
          />
          <FeatureCard
            className="md:col-span-2"
            icon={BellRing}
            title="Device health and alerts"
            body="See which terminals have gone quiet, and find failed deliveries before payroll does."
            d={160}
          >
            <HealthMini />
          </FeatureCard>
          <FeatureCard
            className="md:col-span-3"
            icon={Users}
            title="Roles with fine-grained permissions"
            body="Permissions are defined per page and per action — view, edit, approve. Give each role exactly what it needs."
          />
          <FeatureCard
            className="md:col-span-3"
            icon={ScrollText}
            title="An audit trail you can trust"
            body="Sign-ins, setting changes, two-step resets and other administrative actions are recorded with who did them and when."
            d={80}
          />
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Security (deep, warm dark band with a perspective floor)
// ---------------------------------------------------------------------------

const SECURITY = [
  {
    icon: Layers,
    title: 'Each organization is isolated',
    body: 'Every query is scoped to your organization. Asking for another organization’s records returns “not found”, never their data.',
  },
  {
    icon: Users,
    title: 'Roles and granular permissions',
    body: 'Permissions are defined per page and per action. Change what each role can do at any time.',
  },
  {
    icon: KeyRound,
    title: 'Two-step sign-in',
    body: 'Authenticator-app codes with one-time recovery codes. Workspaces can require it for administrators or for everyone.',
  },
  {
    icon: Signature,
    title: 'Signed webhooks',
    body: 'HMAC-SHA256 or Ed25519 signatures over a timestamp and the body, so receivers can verify origin and reject replays.',
  },
  {
    icon: LockKeyhole,
    title: 'Secrets encrypted at rest',
    body: 'Device credentials and authenticator secrets are stored with AES-256-GCM. Passwords are stored only as salted hashes.',
  },
  {
    icon: ScrollText,
    title: 'Audit log',
    body: 'Administrative actions are recorded with who did them and when.',
  },
];

function Security() {
  return (
    <section
      id="security"
      className="relative isolate scroll-mt-16 overflow-hidden bg-[hsl(var(--mk-ink))] py-24 text-[hsl(38_30%_94%)] sm:py-32"
    >
      <div className="pointer-events-none absolute inset-0 -z-10" aria-hidden>
        <div className="absolute left-1/2 top-0 h-[480px] w-[min(1100px,100%)] -translate-x-1/2 bg-[radial-gradient(50%_60%_at_50%_0%,hsl(36_95%_60%/0.16),transparent_70%)]" />
        <div className="mk-floor absolute inset-x-[-20%] bottom-[-10%] h-[70%]" />
      </div>
      <div className="mx-auto max-w-6xl px-5 sm:px-6">
        <div className="mk-reveal max-w-2xl">
          <Eyebrow tone="amber">Security</Eyebrow>
          <h2 className="mk-display mt-4 text-balance text-[34px] leading-[1.08] sm:text-[46px]">
            Attendance data is personal.{' '}
            <span className="italic text-[hsl(36_95%_70%)]">We treat it that way.</span>
          </h2>
          <p className="mt-5 text-pretty text-base leading-relaxed text-white/70 sm:text-lg">
            These protections are part of the product today, not a roadmap.
          </p>
        </div>
        <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {SECURITY.map((s, i) => (
            <div key={s.title} className="mk-reveal" style={delay((i % 3) * 80)}>
              <Tilt
                max={5}
                className="h-full rounded-2xl border border-white/10 bg-white/[0.04] p-6 backdrop-blur-sm transition-colors duration-500 hover:border-[hsl(36_95%_60%/0.35)] hover:bg-white/[0.06]"
              >
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[hsl(36_95%_60%/0.14)] text-[hsl(36_95%_65%)]">
                  <s.icon className="h-5 w-5" />
                </span>
                <h3 className="mt-5 text-base font-semibold">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-white/65">{s.body}</p>
              </Tilt>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Getting started: timeline whose line fills as you scroll
// ---------------------------------------------------------------------------

const START = [
  {
    icon: Building2,
    title: 'Register your organization',
    body: 'Tell us about your organization and pick your workspace address.',
  },
  {
    icon: UserCog,
    title: 'Become its first administrator',
    body: 'The person who registers becomes the workspace’s Tenant Admin.',
  },
  {
    icon: MailCheck,
    title: 'Verify your email',
    body: 'Click the link we send to activate the workspace. It expires in 24 hours.',
  },
  {
    icon: LogIn,
    title: 'Sign in to your workspace',
    body: 'Your workspace lives at its own address, separate from every other organization.',
  },
  {
    icon: Cpu,
    title: 'Connect terminals, map employees',
    body: 'Add your devices, then link terminal users to employee IDs.',
  },
  {
    icon: Webhook,
    title: 'Deliver to your HR system',
    body: 'Add an integration and punches start flowing, signed and retried.',
  },
];

function GetStarted() {
  const ref = useRef<HTMLOListElement>(null);
  useScrollProgress(ref, { start: 0.8, end: 0.55 });
  return (
    <section id="start" className="relative scroll-mt-16 py-24 sm:py-32">
      <div className="mx-auto max-w-5xl px-5 sm:px-6">
        <SectionHead
          eyebrow="Getting started"
          title={
            <>
              From sign-up to your first <span className="italic">delivered punch</span>
            </>
          }
          body="Setup is self-serve. Each step below is what happens in the product."
          center
        />
        <ol ref={ref} className="relative mt-16 space-y-6 md:space-y-0">
          <span
            className="absolute bottom-2 left-5 top-2 w-px bg-border md:left-1/2 md:-translate-x-1/2"
            aria-hidden
          />
          <span
            className="absolute left-5 top-2 w-px origin-top bg-gradient-to-b from-primary via-primary to-[hsl(var(--mk-amber))] md:left-1/2 md:-translate-x-1/2"
            style={{ height: 'calc((100% - 1rem) * var(--p, 0))' }}
            aria-hidden
          />
          {START.map((s, i) => {
            const right = i % 2 === 1;
            return (
              <li
                key={s.title}
                className={`mk-reveal relative pl-16 md:flex md:min-h-[150px] md:items-center md:pl-0 ${
                  right ? 'md:justify-end' : ''
                }`}
              >
                <span className="absolute left-0 top-1 inline-flex h-10 w-10 items-center justify-center rounded-full border-4 border-background bg-primary text-primary-foreground shadow-md md:left-1/2 md:top-1/2 md:-translate-x-1/2 md:-translate-y-1/2">
                  <s.icon className="h-4 w-4" />
                </span>
                <Tilt
                  max={4}
                  className={`rounded-2xl border border-border bg-card p-5 shadow-sm md:w-[calc(50%-3rem)] ${
                    right ? '' : 'md:text-right'
                  }`}
                >
                  <span className="font-mono text-xs font-semibold text-[hsl(var(--mk-clay))]">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <h3 className="mt-1 text-base font-semibold text-foreground">{s.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{s.body}</p>
                </Tilt>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Final call to action
// ---------------------------------------------------------------------------

function FinalCta() {
  const ref = useRef<HTMLDivElement>(null);
  usePointerVars(ref);
  const tiles: Array<[React.ComponentType<{ className?: string }>, string, string, string]> = [
    [Fingerprint, 'left-[6%] top-[14%]', '120px', '7s'],
    [Webhook, 'right-[8%] top-[18%]', '160px', '8s'],
    [LockKeyhole, 'left-[12%] bottom-[12%]', '90px', '9s'],
    [RotateCcw, 'right-[14%] bottom-[14%]', '140px', '6.5s'],
  ];
  return (
    <section className="pb-24 pt-4 sm:pb-32">
      <div className="mx-auto max-w-6xl px-5 sm:px-6">
        <div
          ref={ref}
          className="mk-reveal mk-stage relative isolate overflow-hidden rounded-[32px] bg-[hsl(var(--mk-ink))] px-6 py-20 text-center text-[hsl(38_30%_94%)] shadow-[0_40px_80px_-40px_hsl(var(--mk-ink)/0.8)] sm:px-12 sm:py-24"
        >
          <div className="pointer-events-none absolute inset-0 -z-10" aria-hidden>
            <div className="absolute inset-0 bg-[radial-gradient(60%_80%_at_20%_0%,hsl(161_48%_30%/0.55),transparent_70%),radial-gradient(50%_70%_at_90%_100%,hsl(16_62%_54%/0.35),transparent_70%)]" />
            <div
              className="absolute inset-0 transition-transform duration-700 [transform-style:preserve-3d]"
              style={{
                transform:
                  'rotateX(calc(var(--py, 0) * -10deg)) rotateY(calc(var(--px, 0) * 14deg))',
              }}
            >
              {tiles.map(([I, pos, z, dur], k) => (
                <div
                  key={k}
                  className={`mk-layer hidden sm:block ${pos}`}
                  style={{ ['--z' as string]: z }}
                >
                  <div
                    className="mk-float inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.07] text-[hsl(36_95%_68%)] shadow-[0_20px_40px_-15px_rgba(0,0,0,0.6)] backdrop-blur"
                    style={{ ['--dur' as string]: dur, ['--mk-delay' as string]: `-${k}s` }}
                  >
                    <I className="h-6 w-6" />
                  </div>
                </div>
              ))}
            </div>
          </div>
          <BrandMark className="mx-auto h-12 w-12 !bg-[hsl(36_95%_60%)] !text-[hsl(var(--mk-ink))]" />
          <h2 className="mk-display mx-auto mt-7 max-w-2xl text-balance text-[36px] leading-[1.05] sm:text-[52px]">
            Give your attendance data{' '}
            <span className="italic text-[hsl(36_95%_70%)]">a safe way home.</span>
          </h2>
          <p className="mx-auto mt-5 max-w-lg text-pretty text-base text-white/70 sm:text-lg">
            Registration takes a few minutes. You will be your workspace’s first administrator.
          </p>
          <div className="mt-10 flex flex-col justify-center gap-3 sm:flex-row">
            <Link
              href="/register"
              className="group relative inline-flex h-12 items-center justify-center gap-2 overflow-hidden rounded-full bg-[hsl(36_95%_60%)] px-7 text-sm font-semibold text-[hsl(var(--mk-ink))] shadow-[0_12px_30px_-10px_hsl(36_95%_55%/0.7)] transition-all duration-300 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--mk-ink))] motion-reduce:hover:translate-y-0"
            >
              <Shine />
              Register your organization
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </Link>
            <Link
              href="/login"
              className="inline-flex h-12 items-center justify-center rounded-full border border-white/20 px-7 text-sm font-semibold transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              Sign in
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
