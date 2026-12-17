/**
 * Terminal clock check.
 *
 * A pushed punch reaches the API within about a second, so
 *   offset = (instant the terminal says the punch happened) − (instant we received it)
 * is the terminal clock's error. Network or retry delays can only make a punch
 * arrive LATER, i.e. push the offset negative — never positive. The best
 * estimate over recent pushes is therefore the LARGEST offset (the least
 * delayed sample). Punch times are still stored exactly as the terminal reports
 * them; this only warns.
 */
export type ClockStatus = 'IN_SYNC' | 'DRIFTING' | 'WRONG' | 'UNKNOWN';

/** Within this, the clock is treated as correct (push latency + small drift). */
export const CLOCK_OK_SECONDS = 120;
/** Beyond this, punches are clearly at the wrong time (e.g. a wrong timezone/DST). */
export const CLOCK_WRONG_SECONDS = 900;
/** Larger gaps are replays of stored history, not a clock reading. */
export const CLOCK_SAMPLE_MAX_SECONDS = 7 * 86_400;

/** Seconds the terminal clock is ahead (+) or behind (−); null if implausible. */
export function measureClockOffset(terminalInstant: Date, receivedAt: Date): number | null {
  const t = terminalInstant.getTime();
  const r = receivedAt.getTime();
  if (!Number.isFinite(t) || !Number.isFinite(r)) return null;
  const seconds = Math.round((t - r) / 1000);
  return Math.abs(seconds) > CLOCK_SAMPLE_MAX_SECONDS ? null : seconds;
}

export function assessClock(samples: Array<number | null | undefined>): {
  status: ClockStatus;
  offsetSeconds: number | null;
} {
  const valid = samples.filter(
    (s): s is number =>
      typeof s === 'number' && Number.isFinite(s) && Math.abs(s) <= CLOCK_SAMPLE_MAX_SECONDS,
  );
  if (valid.length === 0) return { status: 'UNKNOWN', offsetSeconds: null };
  const offsetSeconds = Math.max(...valid);
  const abs = Math.abs(offsetSeconds);
  return {
    status: abs <= CLOCK_OK_SECONDS ? 'IN_SYNC' : abs <= CLOCK_WRONG_SECONDS ? 'DRIFTING' : 'WRONG',
    offsetSeconds,
  };
}
