/**
 * How a terminal's punches are collected is decided by the system from the
 * vendor — not chosen by the user (a choice that did not change behaviour only
 * confused people):
 *  - HIKVISION: HYBRID — push (instant, once the terminal has its push URL)
 *    plus a background pull that backs it up (see punches/collection-cadence.ts).
 *  - SUPREMA: REALTIME — live G-SDK gateway stream plus catch-up on reconnect.
 *  - ZKTECO: PUSH — the terminal pushes over ADMS (Cloud Server), keeping unsent
 *    punches on board (see punches/zkteco-adms.ts).
 *  - others: PULL — no live ingestion path wired yet.
 * `connection_mode` is stored for display/compatibility; any client-supplied
 * value is ignored.
 */
export type CollectionMode = 'HYBRID' | 'REALTIME' | 'PUSH' | 'PULL';

export function collectionModeForVendor(vendor: string | null | undefined): CollectionMode {
  const v = String(vendor ?? '').toUpperCase();
  if (v === 'HIKVISION') return 'HYBRID';
  if (v === 'SUPREMA') return 'REALTIME';
  // ZKTeco terminals push over ADMS (Cloud Server).
  if (v === 'ZKTECO') return 'PUSH';
  return 'PULL';
}
