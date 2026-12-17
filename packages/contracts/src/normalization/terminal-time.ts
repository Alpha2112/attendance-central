/**
 * Punch time handling — one rule for every ingestion path.
 *
 * Two different things are stored for each punch:
 *  - the INSTANT (`punch_time_utc`): a real point in time, always UTC;
 *  - the TERMINAL'S CLOCK READING (`punch_time`, `device_time`): the wall-clock
 *    time shown on the terminal, kept exactly — never shifted by the timezone of
 *    the server running the API.
 *
 * Wall times are passed to MySQL as plain `YYYY-MM-DD HH:MM:SS` strings, so the
 * driver never converts them. The DB pool runs in UTC (`timezone: 'Z'`), so a
 * wall time read back is a Date whose UTC fields ARE the wall time — format it
 * with `formatWallTime`, never with the server's local timezone.
 */

export interface TerminalWallTime {
  /** `YYYY-MM-DD HH:MM:SS` — as shown on the terminal. */
  wall: string;
  /** Same reading with the terminal's own UTC offset, e.g. `…T18:49:12+03:00`. */
  iso: string;
  /** The terminal's configured UTC offset, e.g. `+03:00`. */
  offset: string;
}

const ISO_WITH_OFFSET =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * The terminal's own clock reading from an ISO timestamp that carries an explicit
 * offset (Hikvision: `2026-12-16T18:49:12+03:00`). Null when there is no offset
 * or the value is not a valid timestamp — the caller then falls back to
 * `wallTimeInZone` with the device's configured timezone.
 */
export function parseTerminalWallTime(value: unknown): TerminalWallTime | null {
  if (typeof value !== 'string') return null;
  const m = ISO_WITH_OFFSET.exec(value.trim());
  if (!m) return null;
  const [, date, time, rawOffset] = m as unknown as [string, string, string, string];
  const probe = new Date(`${date}T${time}Z`);
  // Reject impossible dates (2026-13-45) — Date would roll them over silently.
  if (Number.isNaN(probe.getTime()) || probe.toISOString().slice(0, 19) !== `${date}T${time}`) {
    return null;
  }
  const offset =
    rawOffset === 'Z'
      ? '+00:00'
      : rawOffset.includes(':')
        ? rawOffset
        : `${rawOffset.slice(0, 3)}:${rawOffset.slice(3)}`;
  return { wall: `${date} ${time}`, iso: `${date}T${time}${offset}`, offset };
}

function validZone(timeZone: string | null | undefined): string {
  if (!timeZone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

function zonedParts(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: validZone(timeZone),
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}:${get('second')}`,
  };
}

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/** Wall-clock reading of `instant` in an IANA timezone (invalid/empty → UTC). */
export function wallTimeInZone(instant: Date, timeZone: string | null | undefined): string {
  const { date, time } = zonedParts(instant, timeZone ?? 'UTC');
  return `${date} ${time}`;
}

/** `instant` as an ISO string carrying that timezone's offset at that moment. */
export function isoInZone(instant: Date, timeZone: string | null | undefined): string {
  const { date, time } = zonedParts(instant, timeZone ?? 'UTC');
  const wallAsUtc = new Date(`${date}T${time}Z`).getTime();
  const seconds = Math.floor(instant.getTime() / 1000) * 1000;
  return `${date}T${time}${formatOffset(Math.round((wallAsUtc - seconds) / 60000))}`;
}

/**
 * Rebuilds the terminal reading with its offset from the two stored columns: a
 * wall time (read back through the UTC pool) and the instant. Their difference
 * IS the terminal's offset at that punch.
 */
export function isoFromWallAndInstant(wall: Date, instant: Date): string {
  const w = wall.toISOString();
  const minutes = Math.round((wall.getTime() - instant.getTime()) / 60000);
  return `${w.slice(0, 19)}${formatOffset(minutes)}`;
}

/** Display a stored wall time exactly (no server-timezone conversion). */
export function formatWallTime(wall: Date | string | null | undefined): string {
  if (wall == null || wall === '') return '';
  const d = wall instanceof Date ? wall : new Date(String(wall).replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', { timeZone: 'UTC' });
}

/**
 * The instant at which a terminal showing `wall` (`YYYY-MM-DD HH:MM:SS`) in the
 * IANA `timeZone` was punched, plus that reading with its offset. Used for
 * vendors whose records carry only (ZKTeco ADMS, Anviz), the terminal's wall time. DST-safe: the
 * zone offset is taken at the resulting instant (one correction pass covers
 * every real zone). Invalid/empty zone → UTC. Null for a malformed wall time.
 */
export function instantFromWallInZone(
  wall: string,
  timeZone: string | null | undefined,
): { instant: Date; wall: string; iso: string; offset: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})$/.exec(String(wall ?? '').trim());
  if (!m) return null;
  const wallAsUtc = new Date(`${m[1]}T${m[2]}Z`);
  if (
    Number.isNaN(wallAsUtc.getTime()) ||
    wallAsUtc.toISOString().slice(0, 19) !== `${m[1]}T${m[2]}`
  ) {
    return null;
  }
  const offsetAt = (instant: Date): number => {
    const shown = new Date(`${wallTimeInZone(instant, timeZone).replace(' ', 'T')}Z`);
    return shown.getTime() - instant.getTime();
  };
  let instant = new Date(wallAsUtc.getTime() - offsetAt(wallAsUtc));
  instant = new Date(wallAsUtc.getTime() - offsetAt(instant));
  const iso = isoFromWallAndInstant(wallAsUtc, instant);
  return { instant, wall: `${m[1]} ${m[2]}`, iso, offset: iso.slice(19) };
}

/** Result of checking a configured timezone against a terminal's clock reading. */
export interface TerminalZoneCheck {
  /** The terminal's clock reading, `YYYY-MM-DD HH:MM:SS`. */
  terminalWall: string;
  /**
   * UTC offset the terminal clock implies right now (rounded to 15 min, e.g.
   * `+03:00`); null when the clock is too far off to say (unset / wrong date).
   */
  terminalOffset: string | null;
  /** The timezone that was checked (invalid/empty → `UTC`). */
  configuredZone: string;
  /** That zone's UTC offset right now. */
  configuredOffset: string;
  /** True when the configured zone agrees with the terminal clock. */
  matches: boolean;
  /** Zones whose offset matches the terminal clock now; empty when it matches. */
  suggestions: string[];
}

const MAX_SUGGESTIONS = 6;
// Widely used zones, tried first among same-offset candidates.
const COMMON_ZONES = [
  'UTC',
  'Africa/Addis_Ababa',
  'Africa/Nairobi',
  'Africa/Cairo',
  'Africa/Johannesburg',
  'Africa/Lagos',
  'Asia/Riyadh',
  'Asia/Dubai',
  'Asia/Karachi',
  'Asia/Kolkata',
  'Asia/Dhaka',
  'Asia/Bangkok',
  'Asia/Shanghai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Istanbul',
  'Europe/Moscow',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
];

function offsetMinutesAt(instant: Date, timeZone: string): number {
  const shown = new Date(`${wallTimeInZone(instant, timeZone).replace(' ', 'T')}Z`);
  return Math.round((shown.getTime() - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

function allZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return COMMON_ZONES;
  }
}

/**
 * Compares a terminal's clock reading (taken at `now`) with a configured IANA
 * timezone. The terminal's offset is "its wall time − real UTC time", rounded to
 * 15 minutes, so a clock a few minutes fast or slow still reads correctly. When
 * the zone disagrees, it suggests zones with that offset right now — zones in
 * the same region as the configured one first, then common ones. A suggestion
 * only: one reading shows today's offset, not a zone's daylight-saving rules.
 */
export function checkTerminalZone(
  terminalWall: string,
  timeZone: string | null | undefined,
  now: Date = new Date(),
): TerminalZoneCheck | null {
  const reading = instantFromWallInZone(terminalWall, 'UTC');
  if (!reading) return null;
  const configuredZone = validZone(timeZone);
  const configuredMinutes = offsetMinutesAt(now, configuredZone);
  const base = {
    terminalWall: reading.wall,
    configuredZone,
    configuredOffset: formatOffset(configuredMinutes),
  };
  const diffMinutes = (reading.instant.getTime() - now.getTime()) / 60000;
  // Real offsets span −12:00…+14:00; beyond that the clock itself is wrong.
  if (diffMinutes < -12 * 60 - 7.5 || diffMinutes > 14 * 60 + 7.5) {
    return { ...base, terminalOffset: null, matches: false, suggestions: [] };
  }
  const terminalMinutes = Math.round(diffMinutes / 15) * 15;
  const terminalOffset = formatOffset(terminalMinutes);
  if (terminalMinutes === configuredMinutes) {
    return { ...base, terminalOffset, matches: true, suggestions: [] };
  }
  const region = configuredZone.includes('/') ? configuredZone.split('/')[0] + '/' : null;
  const rank = (z: string): number => {
    if (z === 'UTC') return -1; // the plain choice for a terminal kept on UTC
    const common = COMMON_ZONES.indexOf(z);
    if (region && z.startsWith(region)) return common >= 0 ? common : 100;
    return common >= 0 ? 1000 + common : 2000;
  };
  const candidates = [...new Set(['UTC', ...allZones()])].filter(
    (z) => offsetMinutesAt(now, z) === terminalMinutes,
  );
  const suggestions = candidates
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .slice(0, MAX_SUGGESTIONS);
  return { ...base, terminalOffset, matches: false, suggestions };
}
