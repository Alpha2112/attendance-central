// Moved to @attendance/contracts so every ingestion path (API, normalizer
// worker) applies the same time rule. Re-exported for existing imports.
export {
  parseTerminalWallTime,
  instantFromWallInZone,
  type TerminalWallTime,
} from '@attendance/contracts';

import { isoFromWallAndInstant } from '@attendance/contracts';

/**
 * The terminal's clock reading for an instant, given the UTC offset the terminal
 * itself reports (seconds east of UTC, e.g. 10800 for GMT+3). Used for Suprema,
 * whose G-SDK events carry a UTC instant and whose zone is read from the terminal.
 */
export function terminalTimeAtOffset(
  instant: Date,
  offsetSeconds: number,
): { wall: string; iso: string; offset: string } {
  const wholeSecond = Math.floor(instant.getTime() / 1000) * 1000;
  const wall = new Date(wholeSecond + offsetSeconds * 1000);
  const iso = isoFromWallAndInstant(wall, new Date(wholeSecond));
  return { wall: wall.toISOString().slice(0, 19).replace('T', ' '), iso, offset: iso.slice(19) };
}
