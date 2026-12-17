'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  CheckCircle2,
  Clock,
  Radio,
  RefreshCw,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { InfoTip } from '@/components/info-tip';
import { useFeatureAccess } from '@/components/feature-gate';
import { useAuth } from '@/lib/auth';

/** Mirrors the API's `CollectionStatus` (GET /punches/collection/:deviceId). */
export interface CollectionStatus {
  deviceId: number;
  serverTime: string;
  push: {
    /** URL = per-terminal push URL (Hikvision); ADMS = ZKTeco Cloud Server. */
    kind?: 'URL' | 'ADMS' | 'NONE';
    urlConfigured: boolean;
    /** false = no automatic collection for this terminal type. NONE = pull only (Anviz). */
    collectionSupported?: boolean;
    active: boolean;
    lastRequestAt: string | null;
    activeWindowSeconds: number;
  };
  pull: {
    supported: boolean;
    running: boolean;
    mode: 'LIVE' | 'BACKUP';
    intervalSeconds: number;
    lastRunAt: string | null;
    nextRunAt: string | null;
    /** Outcome of the last pull pass, when the collector reports one (Anviz). */
    ok?: boolean | null;
    message?: string | null;
  };
  clock: {
    status: 'IN_SYNC' | 'DRIFTING' | 'WRONG' | 'UNKNOWN';
    offsetSeconds: number | null;
    measuredAt: string | null;
    terminalUtcOffset: string | null;
    samples: number;
  };
  /** Suprema (G-SDK gateway) live stream; `supported` false for other vendors. */
  stream?: {
    supported: boolean;
    state: 'CONNECTED' | 'CONNECTING' | 'DISCONNECTED' | 'PAUSED' | 'NOT_USED';
    connectedSince: string | null;
    lastEventAt: string | null;
  };
  /** Suprema periodic catch-up that re-reads the terminal log. */
  catchup?: {
    supported: boolean;
    intervalSeconds: number;
    lastRunAt: string | null;
    nextRunAt: string | null;
    ok: boolean | null;
    recovered: number;
    message: string | null;
  };
  last24h: { push: number; pull: number; stream?: number; other: number };
  lastPunch: { source: string; punchTimeUtc: string | null; storedAt: string | null } | null;
}

const STREAM_PILL: Record<
  NonNullable<CollectionStatus['stream']>['state'],
  { tone: 'good' | 'idle' | 'off'; label: string }
> = {
  CONNECTED: { tone: 'good', label: 'Connected' },
  CONNECTING: { tone: 'idle', label: 'Connecting…' },
  DISCONNECTED: { tone: 'idle', label: 'Reconnecting' },
  PAUSED: { tone: 'off', label: 'Paused' },
  NOT_USED: { tone: 'off', label: 'Not used' },
};

/** "1 h 2 min", "45 s" — size of a clock error. */
export function durationText(totalSeconds: number): string {
  const s = Math.abs(Math.round(totalSeconds));
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** Plain-language verdict on the terminal clock (shared with the device page tile). */
export function clockVerdict(clock: CollectionStatus['clock'] | undefined): {
  tone: 'good' | 'warn' | 'bad' | 'off';
  title: string;
  detail: string;
} {
  if (!clock || clock.status === 'UNKNOWN' || clock.offsetSeconds == null) {
    return {
      tone: 'off',
      title: 'Not checked yet',
      detail: 'Checked automatically on the next punch that arrives by push.',
    };
  }
  const off = clock.offsetSeconds;
  const dir = off > 0 ? 'ahead' : 'behind';
  if (clock.status === 'IN_SYNC') {
    return {
      tone: 'good',
      title: 'Correct',
      detail: `Within ${durationText(Math.max(1, Math.abs(off)))} of real time.`,
    };
  }
  return {
    tone: clock.status === 'WRONG' ? 'bad' : 'warn',
    title: `${durationText(off)} ${dir}`,
    detail: `The terminal's clock is ${durationText(off)} ${dir} of real time, so punches are recorded at the wrong time. Fix it on the terminal: Time Settings → NTP (or Sync With Computer), and check the time zone / DST.`,
  };
}

const REFRESH_MS = 10_000;

/** "just now", "42s ago", "3 min ago", "2 h ago" — relative to the server clock. */
export function relativeTime(iso: string | null, nowMs: number): string {
  if (!iso) return 'never';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return 'unknown';
  const s = Math.round((nowMs - t) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

/** "in 1 min 20s" / "any moment" — time until the next backup pull. */
function untilTime(iso: string | null, nowMs: number): string {
  if (!iso) return 'soon';
  const s = Math.round((new Date(iso).getTime() - nowMs) / 1000);
  if (s <= 1) return 'any moment';
  if (s < 60) return `in ${s}s`;
  return `in ${Math.floor(s / 60)} min ${s % 60}s`;
}

function every(seconds: number): string {
  if (seconds <= 1) return 'every second';
  if (seconds < 60) return `every ${seconds}s`;
  const m = Math.round(seconds / 60);
  return m === 1 ? 'every minute' : `every ${m} minutes`;
}

type Tone = 'good' | 'idle' | 'off';
const TONE: Record<Tone, string> = {
  good: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
  idle: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30',
  off: 'bg-muted text-muted-foreground border-border',
};

function StatusPill({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${TONE[tone]}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${
          tone === 'good'
            ? 'bg-emerald-400 animate-pulse'
            : tone === 'idle'
              ? 'bg-amber-400'
              : 'bg-muted-foreground'
        }`}
      />
      {children}
    </span>
  );
}

/**
 * "Punch collection" — how this terminal's punches reach the system right now:
 * push (instant) health, the pull cadence that follows from it (slow backup
 * while push works, every second otherwise), and where the last day's punches
 * came from. "Check now" runs one pull on demand (punches.sync + Manual Sync
 * plan feature) — locked, not hidden, without them.
 */
export function PunchCollectionCard({
  deviceId,
  onStatus,
}: {
  deviceId: string;
  onStatus?: (s: CollectionStatus | null) => void;
}) {
  const { can } = useAuth();
  const syncAccess = useFeatureAccess('manual_sync');
  const [status, setStatus] = useState<CollectionStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<{ ok: boolean; text: string } | null>(null);
  // Server-clock offset, so "x ago" is right even when this PC's clock is off.
  const skewRef = useRef(0);
  const [now, setNow] = useState(() => Date.now());
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/punches/collection/${encodeURIComponent(deviceId)}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        setLoadError(
          res.status === 403
            ? 'You don’t have permission to view this terminal’s collection status.'
            : res.status === 404
              ? 'Terminal not found in this workspace.'
              : 'Could not load the collection status.',
        );
        onStatusRef.current?.(null);
        return;
      }
      const data = (await res.json()) as CollectionStatus;
      skewRef.current = new Date(data.serverTime).getTime() - Date.now();
      setStatus(data);
      setLoadError(null);
      onStatusRef.current?.(data);
    } catch {
      setLoadError('Could not reach the server.');
    }
  }, [deviceId]);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), REFRESH_MS);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [load]);

  const serverNow = now + skewRef.current;
  const canCheck = can('punches.sync') && !syncAccess.restricted;
  const checkLockReason = !can('punches.sync')
    ? 'Requires the "Sync Terminal" permission — ask a workspace admin.'
    : syncAccess.reason;

  const checkNow = async () => {
    setChecking(true);
    setCheckResult(null);
    try {
      const res = await fetch(`/api/punches/sync/${encodeURIComponent(deviceId)}`, {
        method: 'POST',
      });
      const body = (await res.json().catch(() => ({}))) as {
        newCount?: number;
        duplicateCount?: number;
        message?: string;
        error?: { message?: string };
      };
      if (!res.ok) {
        setCheckResult({
          ok: false,
          text: body?.error?.message || body?.message || 'The terminal could not be checked.',
        });
      } else if (body.message && !body.newCount) {
        // ZKTeco: the re-send is asked for now and arrives on its next check-in.
        setCheckResult({ ok: true, text: body.message });
      } else {
        const n = body.newCount ?? 0;
        setCheckResult({
          ok: true,
          text:
            n > 0
              ? `Found ${n} punch${n === 1 ? '' : 'es'} that ${n === 1 ? 'was' : 'were'} missing — now collected and sent on.`
              : 'Everything on the terminal is already collected. Nothing was missing.',
        });
      }
    } catch {
      setCheckResult({ ok: false, text: 'Could not reach the terminal.' });
    } finally {
      setChecking(false);
      void load();
    }
  };

  const push = status?.push;
  const pull = status?.pull;
  const stream = status?.stream?.supported ? status.stream : null;
  const catchup = status?.catchup?.supported ? status.catchup : null;
  const adms = push?.kind === 'ADMS' ? push : null;
  const canCheckHere = Boolean(pull?.supported || stream || adms?.urlConfigured);
  // Terminal types that never push (Anviz): pull is the only, live, path.
  const pullOnly = push?.kind === 'NONE';
  const pullFailed = pull?.ok === false;
  const pushTone: Tone = pullOnly
    ? 'off'
    : push?.active
      ? 'good'
      : push?.urlConfigured
        ? 'idle'
        : 'off';
  const pushLabel = pullOnly
    ? 'Not used'
    : push?.active
      ? 'Active'
      : push?.urlConfigured
        ? 'Waiting for terminal'
        : 'Not set up';
  const pullTone: Tone = !pull?.supported || !pull.running ? 'off' : pullFailed ? 'idle' : 'good';
  const pullLabel = !pull?.supported
    ? 'Not used'
    : !pull.running
      ? pullOnly
        ? 'Paused (terminal stopped)'
        : 'Paused (terminal offline)'
      : pullFailed
        ? 'Problem'
        : pull.mode === 'BACKUP'
          ? 'Backup'
          : 'Live';

  return (
    <Card className="border-border/60 bg-card/60 backdrop-blur-md">
      <CardHeader className="p-4 pb-2 flex flex-row items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
            Punch collection
            <InfoTip
              text={
                stream
                  ? 'Live stream: the Suprema gateway delivers each punch the moment it happens. Catch-up: the system re-reads the terminal’s log on a schedule for anything the stream missed. Both run together; every punch is stored and sent to HR only once.'
                  : 'Push: the terminal sends each punch the moment it happens. Pull: the system asks the terminal for anything new. Both run together; every punch is stored and sent to HR only once.'
              }
            />
          </CardTitle>
          <CardDescription className="text-xs">
            How this terminal’s punches reach the system — updates every 10 seconds
          </CardDescription>
        </div>
        {canCheckHere && (
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs shrink-0"
            disabled={checking || !canCheck}
            title={
              canCheck ? 'Ask the terminal now for any punch that was missed' : checkLockReason
            }
            aria-label={canCheck ? 'Check terminal now' : 'Check terminal now (locked)'}
            onClick={checkNow}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
            {checking ? 'Checking…' : 'Check now'}
          </Button>
        )}
      </CardHeader>

      <CardContent className="p-4 pt-1 space-y-3 text-xs">
        {loadError && !status && (
          <p className="text-danger-600 dark:text-danger-300">{loadError}</p>
        )}
        {!status && !loadError && <p className="text-muted-foreground">Loading…</p>}

        {status && stream && catchup && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Live stream (Suprema G-SDK gateway) */}
            <div className="rounded-lg border border-border/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-semibold text-foreground">
                  <Zap className="h-3.5 w-3.5 text-amber-400" /> Live stream · instant
                </span>
                <StatusPill tone={STREAM_PILL[stream.state].tone}>
                  {STREAM_PILL[stream.state].label}
                </StatusPill>
              </div>
              <p className="text-muted-foreground">
                {stream.state === 'CONNECTED'
                  ? 'The Suprema gateway delivers each punch the moment it happens.'
                  : stream.state === 'PAUSED'
                    ? 'The terminal is stopped in the registry, so nothing is collected.'
                    : 'The gateway can’t reach the terminal right now. It retries every 15 seconds; punches stay on the terminal and are collected when it’s back.'}
              </p>
              <p className="font-mono text-[11px] text-muted-foreground">
                {stream.state === 'CONNECTED'
                  ? `Connected ${relativeTime(stream.connectedSince, serverNow)} · last event ${relativeTime(stream.lastEventAt, serverNow)}`
                  : `Last event: ${relativeTime(stream.lastEventAt, serverNow)}`}
              </p>
            </div>

            {/* Catch-up */}
            <div className="rounded-lg border border-border/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-semibold text-foreground">
                  <ArrowDownToLine className="h-3.5 w-3.5 text-sky-400" /> Catch-up ·{' '}
                  {every(catchup.intervalSeconds)}
                </span>
                <StatusPill
                  tone={catchup.ok === true ? 'good' : catchup.ok === false ? 'idle' : 'off'}
                >
                  {catchup.ok === true ? 'Working' : catchup.ok === false ? 'Problem' : 'Starting'}
                </StatusPill>
              </div>
              <p className="text-muted-foreground">
                {catchup.ok === false
                  ? catchup.message
                  : catchup.recovered > 0
                    ? `Re-reads the terminal’s log for anything the stream missed. The last check found ${catchup.recovered} missing punch${catchup.recovered === 1 ? '' : 'es'} and collected ${catchup.recovered === 1 ? 'it' : 'them'}.`
                    : 'Re-reads the terminal’s log for anything the stream missed.'}
              </p>
              <p className="font-mono text-[11px] text-muted-foreground">
                Last check: {relativeTime(catchup.lastRunAt, serverNow)}
                {catchup.nextRunAt && ` · next ${untilTime(catchup.nextRunAt, serverNow)}`}
              </p>
            </div>
          </div>
        )}

        {status && push?.collectionSupported === false && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-amber-700 dark:text-amber-300">
            Automatic punch collection isn’t available for this terminal type yet. The terminal is
            monitored (reachable / offline), but its punches are not collected or sent to HR.
          </div>
        )}

        {status && push && pull && push.collectionSupported !== false && (
          <>
            {!stream && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Push */}
                <div className="rounded-lg border border-border/60 p-3 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-semibold text-foreground">
                      <Zap className="h-3.5 w-3.5 text-amber-400" /> Push · instant
                    </span>
                    <StatusPill tone={pushTone}>{pushLabel}</StatusPill>
                  </div>
                  <p className="text-muted-foreground">
                    {pullOnly
                      ? 'This terminal type doesn’t push punches — the system pulls them from it instead.'
                      : adms
                        ? push.active
                          ? 'The terminal sends each punch to the server within seconds (Cloud Server / ADMS).'
                          : push.urlConfigured
                            ? 'Push is on, but the terminal hasn’t checked in recently. Check its Cloud Server settings and network — it keeps its punches and sends them once it reconnects.'
                            : 'Push is off. Turn it on from the device list (⋯ → Push (Cloud Server)) — this terminal type sends its punches itself.'
                        : push.active
                          ? 'The terminal sends each punch the moment it happens.'
                          : push.urlConfigured
                            ? `A push URL exists, but the terminal hasn’t used it in the last ${Math.round(push.activeWindowSeconds / 60)} minutes. Pull is covering in the meantime.`
                            : 'No push URL is set up for this terminal. Pull collects every punch instead.'}
                  </p>
                  {!pullOnly && (
                    <p className="font-mono text-[11px] text-muted-foreground">
                      Last signal from terminal: {relativeTime(push.lastRequestAt, serverNow)}
                    </p>
                  )}
                </div>

                {/* Pull — or, for ZKTeco push, the terminal's own backlog */}
                {adms ? (
                  <div className="rounded-lg border border-border/60 p-3 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 font-semibold text-foreground">
                        <ArrowDownToLine className="h-3.5 w-3.5 text-sky-400" /> Backlog · on the
                        terminal
                      </span>
                      <StatusPill tone={adms.urlConfigured ? 'good' : 'off'}>
                        {adms.urlConfigured ? 'Kept' : 'Not used'}
                      </StatusPill>
                    </div>
                    <p className="text-muted-foreground">
                      The terminal keeps any punch it couldn’t send and re-sends it when it
                      reconnects. Check now asks it to re-send everything since it was registered;
                      only missing punches are added.
                    </p>
                  </div>
                ) : (
                  <div className="rounded-lg border border-border/60 p-3 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 font-semibold text-foreground">
                        <ArrowDownToLine className="h-3.5 w-3.5 text-sky-400" /> Pull ·{' '}
                        {every(pull.intervalSeconds)}
                      </span>
                      <StatusPill tone={pullTone}>{pullLabel}</StatusPill>
                    </div>
                    <p className="text-muted-foreground">
                      {!pull.supported
                        ? 'This terminal type streams punches itself; no polling needed.'
                        : !pull.running
                          ? pullOnly
                            ? 'The terminal is stopped in the registry. Start it to resume collection.'
                            : 'The terminal is offline. Pull resumes and catches up automatically when it’s back.'
                          : pullFailed && pull.message
                            ? pull.message
                            : pull.mode === 'BACKUP'
                              ? 'Push is working, so pull only double-checks for anything push missed.'
                              : `The system asks the terminal for new punches ${every(pull.intervalSeconds)}.`}
                    </p>
                    {pull.supported && pull.running && (
                      <p className="font-mono text-[11px] text-muted-foreground">
                        Last check: {relativeTime(pull.lastRunAt, serverNow)}
                        {pull.mode === 'BACKUP' &&
                          ` · next ${untilTime(pull.nextRunAt, serverNow)}`}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1">
                <Radio className="h-3.5 w-3.5" /> Last 24 h:{' '}
                {stream ? (
                  <>
                    <span className="text-foreground font-semibold">
                      {status.last24h.stream ?? 0}
                    </span>{' '}
                    live ·{' '}
                    <span className="text-foreground font-semibold">{status.last24h.pull}</span> by
                    catch-up
                  </>
                ) : (
                  <>
                    <span className="text-foreground font-semibold">{status.last24h.push}</span> by
                    push ·{' '}
                    <span className="text-foreground font-semibold">{status.last24h.pull}</span> by
                    pull
                  </>
                )}
                {status.last24h.other > 0 && (
                  <>
                    {' '}
                    · <span className="text-foreground font-semibold">
                      {status.last24h.other}
                    </span>{' '}
                    other
                  </>
                )}
              </span>
              <span>
                Last punch:{' '}
                {status.lastPunch
                  ? `${relativeTime(status.lastPunch.storedAt, serverNow)} via ${status.lastPunch.source.toLowerCase()}`
                  : 'none yet'}
              </span>
              <span className="flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" /> Terminal clock:{' '}
                <span
                  className={`font-semibold ${
                    clockVerdict(status.clock).tone === 'good'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : clockVerdict(status.clock).tone === 'off'
                        ? 'text-foreground'
                        : 'text-danger-600 dark:text-danger-400'
                  }`}
                >
                  {clockVerdict(status.clock).title}
                </span>
                {status.clock.terminalUtcOffset && (
                  <span className="font-mono">(UTC{status.clock.terminalUtcOffset})</span>
                )}
              </span>
              <span className="flex items-center gap-1">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" /> Each punch is stored and
                sent to HR once
              </span>
            </div>

            {(status.clock.status === 'DRIFTING' || status.clock.status === 'WRONG') && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-200"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  <span className="font-semibold">
                    Terminal clock is {clockVerdict(status.clock).title}.
                  </span>{' '}
                  {clockVerdict(status.clock).detail} Punch times are still saved exactly as the
                  terminal reports them.
                </span>
              </div>
            )}
          </>
        )}

        {checkResult && (
          <div
            role="status"
            className={`flex items-center gap-2 rounded-lg border p-2.5 ${
              checkResult.ok
                ? 'bg-emerald-50 border-emerald-300 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-500/40 dark:text-emerald-300'
                : 'bg-danger-50 border-danger-300 text-danger-800 dark:bg-danger-950/40 dark:border-danger-500/40 dark:text-danger-300'
            }`}
          >
            {checkResult.ok && <CheckCircle2 className="h-4 w-4 shrink-0" />}
            {checkResult.text}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
