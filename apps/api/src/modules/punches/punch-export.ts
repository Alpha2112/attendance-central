/**
 * CSV export of punch logs. Pure helpers (no I/O) so escaping is unit-testable.
 */

/** Safety cap on one export (a technical bound, not a plan limit). */
export const MAX_EXPORT_ROWS = 50_000;

/**
 * One CSV cell, RFC 4180-quoted. Values that a spreadsheet would run as a
 * formula (leading = + - @, or a leading tab/CR) are prefixed with `'` so they
 * open as text — punch data includes free-text names from devices/mappings.
 */
export function csvCell(value: unknown): string {
  let s = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n']/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export interface PunchExportRow {
  id: number;
  eventDate: string;
  employeeId: string;
  employeeName: string;
  department: string;
  deviceCode: string;
  vendor: string;
  punchType: string;
  verificationType: string;
  punchTime: string;
  punchTimeUtc: string;
  source: string;
  syncMode: string;
  fingerprint: string;
}

const HEADERS: Array<[string, (r: PunchExportRow) => unknown]> = [
  ['ID', (r) => r.id],
  ['Event Date', (r) => r.eventDate],
  ['Employee ID', (r) => r.employeeId],
  ['Employee Name', (r) => r.employeeName],
  ['Department', (r) => r.department],
  ['Device Code', (r) => r.deviceCode],
  ['Vendor', (r) => r.vendor],
  ['Punch Type', (r) => r.punchType],
  ['Verification Mode', (r) => r.verificationType],
  ['Punch Time Local', (r) => r.punchTime],
  ['Punch Time UTC', (r) => r.punchTimeUtc],
  ['Source', (r) => r.source],
  ['Sync Mode', (r) => (r.syncMode === 'MANUAL' ? 'Manual' : 'Automatic')],
  ['SHA256 Fingerprint', (r) => r.fingerprint],
];

/** The whole CSV document (CRLF line endings, header row first). */
export function toPunchCsv(rows: PunchExportRow[]): string {
  const lines = [HEADERS.map(([h]) => csvCell(h)).join(',')];
  for (const r of rows) lines.push(HEADERS.map(([, get]) => csvCell(get(r))).join(','));
  return lines.join('\r\n') + '\r\n';
}
