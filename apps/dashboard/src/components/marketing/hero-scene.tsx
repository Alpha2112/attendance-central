'use client';

/**
 * Hero 3D scene, CSS only: a biometric terminal, the workspace's live-punch
 * screen and the delivery receipt float at different depths and lean toward
 * the pointer. One sample punch travels through all three, mirroring what the
 * product does: capture → match → signed delivery. Sample data, fictional.
 */

import React from 'react';
import { Check, Fingerprint, Link2, Webhook } from 'lucide-react';
import { useTicker } from './motion';

export const SAMPLE_PUNCHES = [
  {
    name: 'Selam T.',
    emp: 'EMP-0142',
    user: '0142',
    dev: 'Main gate',
    vendor: 'ZKTeco',
    dir: 'IN',
    time: '08:02',
  },
  {
    name: 'Daniel M.',
    emp: 'EMP-0087',
    user: '0087',
    dev: 'Warehouse',
    vendor: 'Hikvision',
    dir: 'IN',
    time: '08:04',
  },
  {
    name: 'Hana G.',
    emp: 'EMP-0213',
    user: '0213',
    dev: 'Lobby',
    vendor: 'Suprema',
    dir: 'IN',
    time: '08:05',
  },
  {
    name: 'Yonas B.',
    emp: 'EMP-0031',
    user: '0031',
    dev: 'Plant B',
    vendor: 'Anviz',
    dir: 'OUT',
    time: '08:07',
  },
  {
    name: 'Liya A.',
    emp: 'EMP-0178',
    user: '0178',
    dev: 'Main gate',
    vendor: 'ZKTeco',
    dir: 'IN',
    time: '08:09',
  },
  {
    name: 'Samuel H.',
    emp: 'EMP-0095',
    user: '0095',
    dev: 'Lobby',
    vendor: 'Suprema',
    dir: 'IN',
    time: '08:11',
  },
] as const;

const N = SAMPLE_PUNCHES.length;
const at = (i: number) => SAMPLE_PUNCHES[((i % N) + N) % N]!;

export function HeroScene() {
  const i = useTicker(N, 2800);
  const now = at(i);
  const rows = [0, 1, 2, 3, 4].map((k) => ({ e: at(i - k), k }));

  return (
    <div className="mk-stage relative mx-auto aspect-[10/8] w-full max-w-[580px]">
      <p className="sr-only">
        Illustration: a fingerprint terminal records a clock-in, the workspace&apos;s live punch
        screen lists it, and a receipt shows it was delivered to the HR system as a signed webhook.
      </p>
      <div className="mk-stage-inner absolute inset-0" aria-hidden>
        {/* Soft floor shadow */}
        <div
          className="mk-layer bottom-[0%] left-[6%] h-[34%] w-[90%] rounded-[50%] bg-[radial-gradient(closest-side,hsl(var(--mk-ink)/0.28),transparent)] dark:bg-[radial-gradient(closest-side,hsl(0_0%_0%/0.7),transparent)]"
          style={{ ['--z' as string]: '-90px' }}
        />

        {/* Workspace window: live punches */}
        <div className="mk-layer left-[17%] top-[9%] w-[80%]" style={{ ['--z' as string]: '0px' }}>
          <div className="mk-frame overflow-hidden">
            <div className="flex items-center gap-1.5 border-b border-border/70 bg-muted/50 px-3 py-2">
              <span className="h-2 w-2 rounded-full bg-[#ff5f57]/80" />
              <span className="h-2 w-2 rounded-full bg-[#febc2e]/80" />
              <span className="h-2 w-2 rounded-full bg-[#28c840]/80" />
              <span className="mx-auto truncate rounded bg-background/80 px-2 py-0.5 font-mono text-[9px] text-muted-foreground">
                acme.techive.app / live
              </span>
            </div>
            <div className="p-3 sm:p-4">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground sm:text-xs">
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60 motion-reduce:hidden" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                  </span>
                  Live punches
                </span>
                <span className="rounded-full bg-muted px-2 py-0.5 text-[9px] text-muted-foreground">
                  Sample data
                </span>
              </div>
              <ul className="mt-2.5 space-y-1.5">
                {rows.map(({ e, k }) => (
                  <li
                    key={`${i}-${k}`}
                    className={`grid grid-cols-[auto_1fr_auto] items-center gap-2 rounded-lg border border-border/60 bg-background/70 px-2 py-1.5 text-[9.5px] sm:text-[10.5px] ${
                      k === 0
                        ? 'border-primary/30 bg-primary/[0.06] animate-in fade-in slide-in-from-top-2 duration-700'
                        : ''
                    }`}
                    style={{ opacity: 1 - k * 0.14 }}
                  >
                    <span
                      className={`rounded-full px-1.5 py-px text-[8.5px] font-bold ${
                        e.dir === 'IN'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {e.dir}
                    </span>
                    <span className="min-w-0 truncate">
                      <span className="font-medium text-foreground">{e.name}</span>
                      <span className="text-muted-foreground"> · {e.dev}</span>
                    </span>
                    <span className="flex items-center gap-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                      <Check className="h-2.5 w-2.5" />
                      <span className="hidden sm:inline">Delivered</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
          {/* Employee match */}
          <div
            className="mk-layer right-[-6%] top-[calc(100%-1.5rem)] w-[58%]"
            style={{ ['--z' as string]: '120px' }}
          >
            <div
              className="mk-float"
              style={{ ['--dur' as string]: '8s', ['--mk-delay' as string]: '-3s' }}
            >
              <div className="mk-frame flex items-center gap-2.5 p-2.5 sm:p-3">
                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--mk-amber)/0.18)] text-[hsl(var(--mk-clay))] sm:h-8 sm:w-8">
                  <Link2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </span>
                <div key={i} className="min-w-0 animate-in fade-in duration-500">
                  <p className="text-[10px] font-semibold text-foreground sm:text-[11.5px]">
                    Matched to employee
                  </p>
                  <p className="truncate font-mono text-[8.5px] text-muted-foreground sm:text-[9.5px]">
                    user {now.user} → {now.emp}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Connector: terminal → workspace */}
        <svg
          className="mk-layer inset-0 h-full w-full overflow-visible"
          style={{ ['--z' as string]: '45px' }}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          <path
            d="M 24 52 C 30 46, 30 40, 38 36"
            fill="none"
            stroke="hsl(var(--mk-amber))"
            strokeWidth="2"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className="mk-dash"
          />
          <path
            d="M 78 30 C 84 24, 86 18, 84 12"
            fill="none"
            stroke="hsl(var(--primary))"
            strokeWidth="2"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className="mk-dash"
          />
        </svg>

        {/* Biometric terminal */}
        <div className="mk-layer left-[0%] top-[33%] w-[29%]" style={{ ['--z' as string]: '95px' }}>
          <div
            className="mk-float"
            style={{ ['--dur' as string]: '6.5s', ['--mk-delay' as string]: '-1s' }}
          >
            <div className="rounded-[18px] bg-gradient-to-b from-[hsl(24_14%_22%)] to-[hsl(24_16%_10%)] p-[7%] shadow-[0_30px_50px_-20px_hsl(24_30%_8%/0.6),inset_0_1px_0_hsl(0_0%_100%/0.12)]">
              <div className="relative aspect-[4/5] overflow-hidden rounded-[10px] bg-gradient-to-b from-[hsl(var(--mk-ink))] to-[hsl(160_40%_6%)] text-center">
                <div className="mk-scan absolute inset-x-[10%] h-px bg-[hsl(var(--mk-amber))] shadow-[0_0_12px_2px_hsl(var(--mk-amber)/0.7)]" />
                <div className="flex h-full flex-col items-center justify-center gap-[6%] px-1">
                  <Fingerprint
                    className="h-[34%] w-[34%] text-[hsl(var(--mk-amber))]"
                    strokeWidth={1.4}
                  />
                  <span className="font-mono text-[10px] font-semibold text-white/90 sm:text-xs">
                    {now.time}
                  </span>
                  <span
                    key={i}
                    className="max-w-full truncate text-[8px] text-emerald-300 animate-in fade-in duration-500 sm:text-[9.5px]"
                  >
                    ✓ {now.name}
                  </span>
                </div>
              </div>
              <div className="mx-auto mt-[9%] flex w-[46%] items-center justify-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_hsl(150_80%_55%)]" />
                <span className="h-1 flex-1 rounded-full bg-white/15" />
              </div>
            </div>
            <p className="mt-2 text-center text-[9px] font-medium text-muted-foreground sm:text-[10px]">
              {now.dev} · {now.vendor}
            </p>
          </div>
        </div>

        {/* Delivery receipt */}
        <div
          className="mk-layer right-[0%] top-[-2%] w-[50%]"
          style={{ ['--z' as string]: '150px' }}
        >
          <div className="mk-float" style={{ ['--dur' as string]: '7.5s' }}>
            <div className="mk-frame flex items-start gap-2.5 p-2.5 sm:p-3">
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground sm:h-8 sm:w-8">
                <Webhook className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              </span>
              <div className="min-w-0">
                <p className="text-[10px] font-semibold text-foreground sm:text-[11.5px]">
                  Delivered to HR system
                </p>
                <p
                  key={i}
                  className="truncate font-mono text-[8.5px] text-muted-foreground animate-in fade-in duration-500 sm:text-[9.5px]"
                >
                  200 OK · ed25519 · {at(i - 1).emp}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
