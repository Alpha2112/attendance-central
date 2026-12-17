/**
 * ZKTeco ADMS ("Cloud Server" / iclock) push protocol — pure helpers.
 *
 * A terminal in ADMS mode is configured with only the server's host and port;
 * it always calls these fixed paths and names itself with its serial number:
 *   GET  /iclock/cdata?SN=…&options=all      handshake → our options reply
 *   POST /iclock/cdata?SN=…&table=ATTLOG&Stamp=…   attendance rows (text)
 *   POST /iclock/cdata?SN=…&table=OPERLOG|…  other tables → acknowledged, ignored
 *   GET  /iclock/getrequest?SN=…             poll for a queued command
 *   POST /iclock/devicecmd?SN=…              result of a command
 * Replies are plain text. Anything but "OK" on an upload makes the terminal keep
 * the batch and retry it later, which is how an unsaved punch is never lost.
 */

/** Seconds between the terminal's command polls (getrequest). */
export const ADMS_POLL_DELAY_SECONDS = 10;
/** Seconds the terminal waits before retrying a failed upload. */
export const ADMS_ERROR_DELAY_SECONDS = 30;
/** Push is "receiving" while the terminal was heard from within this. */
export const ADMS_LIVE_WINDOW_MS = 3 * ADMS_POLL_DELAY_SECONDS * 1000 + 30_000;

/** A serial number as terminals send it: printable, no separators, bounded. */
export function normalizeAdmsSerial(value: unknown): string | null {
  const sn = String(Array.isArray(value) ? value[0] : (value ?? '')).trim();
  return /^[A-Za-z0-9_-]{3,64}$/.test(sn) ? sn : null;
}

/** The upload stamp a terminal attaches to an ATTLOG batch (non-negative integer). */
export function parseAdmsStamp(value: unknown): number | null {
  const raw = String(Array.isArray(value) ? value[0] : (value ?? '')).trim();
  if (!/^\d{1,15}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * The handshake reply. `attlogStamp` = the stamp of the last batch fully stored
 * (null → "None": the terminal sends its log; history from before registration
 * is then skipped by the collection-start rule). Other tables are switched off
 * (OPERLOG/photos stamps at their max) — only attendance rows are collected.
 */
export function buildAdmsOptionsReply(serial: string, attlogStamp: number | null): string {
  return [
    `GET OPTION FROM: ${serial}`,
    `ATTLOGStamp=${attlogStamp ?? 'None'}`,
    'OPERLOGStamp=9999',
    'ATTPHOTOStamp=9999',
    `ErrorDelay=${ADMS_ERROR_DELAY_SECONDS}`,
    `Delay=${ADMS_POLL_DELAY_SECONDS}`,
    'TransTimes=00:00;14:05',
    'TransInterval=1',
    'TransFlag=TransData AttLog',
    'Realtime=1',
    'Encrypt=None',
    '',
  ].join('\n');
}

/**
 * "Send me your attendance rows between these times" — queued by Check now and
 * returned on the terminal's next getrequest poll. Times are the terminal's own
 * wall clock, so the caller passes a formatter for the device's timezone.
 */
export function buildAdmsAttlogQuery(
  commandId: number,
  from: Date,
  to: Date,
  wallInDeviceZone: (d: Date) => string,
): string {
  return (
    `C:${commandId}:DATA QUERY ATTLOG StartTime=${wallInDeviceZone(from)}` +
    `\tEndTime=${wallInDeviceZone(to)}\n`
  );
}

/** The table name of an upload (`ATTLOG`, `OPERLOG`, …), upper-cased. */
export function admsTable(value: unknown): string {
  return String(Array.isArray(value) ? value[0] : (value ?? ''))
    .trim()
    .toUpperCase();
}

/** Body of an ADMS request as text, whatever parser (or none) handled it. */
export function admsBodyText(body: unknown): string {
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  // Sent as form-urlencoded: Fastify already split it into fields. A raw ATTLOG
  // row has no "=", so it comes back as a key with an empty value.
  if (body && typeof body === 'object') {
    return Object.entries(body as Record<string, unknown>)
      .map(([k, v]) => (v === '' || v == null ? k : `${k}=${String(v)}`))
      .join('&');
  }
  return '';
}

/**
 * When each ZKTeco terminal last called the ADMS receiver (any request: its
 * command poll every few seconds is the heartbeat). Process-wide, in memory, so
 * the device health monitor can tell "reachable only by push" (a terminal behind
 * NAT, whose TCP port 4370 is closed to us) from "offline".
 */
const admsLastSeen = new Map<number, number>();

export function markAdmsSeen(deviceId: number, now: number = Date.now()): void {
  admsLastSeen.set(deviceId, now);
}

export function admsLastSeenAt(deviceId: number): number | undefined {
  return admsLastSeen.get(deviceId);
}

export function admsSeenRecently(deviceId: number, now: number = Date.now()): boolean {
  const at = admsLastSeen.get(deviceId);
  return at !== undefined && now - at <= ADMS_LIVE_WINDOW_MS;
}

/** Test hook. */
export function resetAdmsPresence(): void {
  admsLastSeen.clear();
}
