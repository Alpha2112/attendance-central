/**
 * Where automatic collection starts for a terminal.
 *
 * Automatic collection (Hikvision pull, Suprema catch-up) only takes punches
 * made since the terminal was registered. A terminal's on-board memory can hold
 * years of history; registering (or re-registering) it must not flood HR with
 * that history. Older punches are imported deliberately through Manual Sync,
 * where the operator picks the date range and reviews before anything is sent.
 *
 * Live events (Hikvision push, Suprema live stream) are never filtered — they
 * are new by definition. A small grace absorbs a terminal clock that runs a
 * little behind (the clock check warns when it is off by more).
 */
export const COLLECTION_START_GRACE_MS = 15 * 60 * 1000;

export function collectionStartMs(registeredAt: Date | string | null | undefined): number | null {
  if (registeredAt == null) return null;
  const t = (registeredAt instanceof Date ? registeredAt : new Date(registeredAt)).getTime();
  return Number.isNaN(t) ? null : t - COLLECTION_START_GRACE_MS;
}

/** True when an automatically collected punch predates the terminal's registration. */
export function isBeforeCollectionStart(
  registeredAt: Date | string | null | undefined,
  punchInstant: Date,
): boolean {
  const start = collectionStartMs(registeredAt);
  return start !== null && punchInstant.getTime() < start;
}
