/**
 * Punch-collection cadence for pull-capable (Hikvision) terminals.
 *
 * A terminal can deliver punches two ways:
 *  - PUSH: the terminal calls its per-terminal push URL the moment someone punches.
 *  - PULL: the background poller asks the terminal for anything newer than the bookmark.
 *
 * Both are safe together (bookmark + event fingerprint + receiver event-id dedupe).
 * When push is healthy, polling every second is wasted load, so pull drops to a slow
 * BACKUP cadence that only exists to recover anything push missed. As soon as push
 * goes quiet for longer than the active window, pull returns to LIVE (every tick) —
 * the safe default, so a broken push setup can never delay punches for long.
 *
 * Pure functions only — the caller owns the clocks and the per-device state.
 */

export type PullMode = 'LIVE' | 'BACKUP';

export interface CollectionCadenceConfig {
  /** How often pull runs while push is active (backup). */
  backupPullIntervalMs: number;
  /** How long after the last push request push still counts as active. */
  pushActiveWindowMs: number;
}

export const DEFAULT_BACKUP_PULL_INTERVAL_MS = 120_000; // 2 minutes
export const DEFAULT_PUSH_ACTIVE_WINDOW_MS = 900_000; // 15 minutes

// Guard rails: a typo in an env var must never turn the backup into a hammer
// (too small) or silently disable recovery for a day (too large).
const MIN_BACKUP_MS = 10_000;
const MAX_BACKUP_MS = 3_600_000;
const MIN_WINDOW_MS = 60_000;
const MAX_WINDOW_MS = 86_400_000;

function boundedMs(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function readCollectionCadenceConfig(
  env: Record<string, string | undefined> = process.env,
): CollectionCadenceConfig {
  const backupPullIntervalMs = boundedMs(
    env['HIKVISION_BACKUP_PULL_INTERVAL_MS'],
    DEFAULT_BACKUP_PULL_INTERVAL_MS,
    MIN_BACKUP_MS,
    MAX_BACKUP_MS,
  );
  // The window must outlast at least one backup cycle, or push would flap
  // between "active" and "inactive" between two backup pulls.
  const pushActiveWindowMs = Math.max(
    boundedMs(
      env['HIKVISION_PUSH_ACTIVE_WINDOW_MS'],
      DEFAULT_PUSH_ACTIVE_WINDOW_MS,
      MIN_WINDOW_MS,
      MAX_WINDOW_MS,
    ),
    backupPullIntervalMs * 2,
  );
  return { backupPullIntervalMs, pushActiveWindowMs };
}

/** Push counts as active when the terminal reached its push URL recently. */
export function isPushActive(
  now: number,
  lastPushAt: number | undefined,
  cfg: CollectionCadenceConfig,
): boolean {
  return lastPushAt != null && now - lastPushAt >= 0 && now - lastPushAt <= cfg.pushActiveWindowMs;
}

export function pullModeFor(
  now: number,
  lastPushAt: number | undefined,
  cfg: CollectionCadenceConfig,
): PullMode {
  return isPushActive(now, lastPushAt, cfg) ? 'BACKUP' : 'LIVE';
}

/** Should the background poller pull this terminal on this tick? */
export function shouldPullNow(
  now: number,
  lastPushAt: number | undefined,
  lastPullAt: number | undefined,
  cfg: CollectionCadenceConfig,
): boolean {
  if (pullModeFor(now, lastPushAt, cfg) === 'LIVE') return true;
  if (lastPullAt == null) return true;
  return now - lastPullAt >= cfg.backupPullIntervalMs;
}

/**
 * Suprema (G-SDK gateway) terminals stream every punch live; a periodic
 * catch-up re-reads the terminal's on-board log from the saved bookmark so a
 * silently dead stream (half-open TCP, gateway restart) can never lose punches
 * for longer than one interval. Same guard rails as the Hikvision backup pull.
 */
export const DEFAULT_SUPREMA_CATCHUP_INTERVAL_MS = 120_000; // 2 minutes

export function readSupremaCatchupIntervalMs(
  env: Record<string, string | undefined> = process.env,
): number {
  return boundedMs(
    env['SUPREMA_CATCHUP_INTERVAL_MS'],
    DEFAULT_SUPREMA_CATCHUP_INTERVAL_MS,
    MIN_BACKUP_MS,
    MAX_BACKUP_MS,
  );
}

/** A streaming terminal is due a catch-up when the last one is an interval old. */
export function isCatchupDue(now: number, lastRunAt: number | undefined, intervalMs: number) {
  return lastRunAt == null || now - lastRunAt >= intervalMs;
}

/**
 * Anviz (TC_B over TCP) has no push to this server: the terminal's NEW records
 * are pulled on a short cycle. Each pass is one small request when nothing is
 * new, so 5 s keeps punches near-live without loading the terminal.
 */
export const DEFAULT_ANVIZ_POLL_INTERVAL_MS = 5_000;

export function readAnvizPollIntervalMs(
  env: Record<string, string | undefined> = process.env,
): number {
  return boundedMs(env['ANVIZ_POLL_INTERVAL_MS'], DEFAULT_ANVIZ_POLL_INTERVAL_MS, 2_000, 600_000);
}
