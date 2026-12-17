import { type ResultSetHeader } from 'mysql2/promise';
import { type DatabaseClient } from './pool.js';
import { type AppLogger } from '@attendance/logging';

/**
 * Transactional-outbox retention (REL-D).
 *
 * `outbox_events` grows with every emitted domain event and is never pruned, so a
 * busy sender accumulates delivered rows forever. This prunes only rows that are
 * safely done — `status = 'PUBLISHED'` AND `published_at` older than the retention
 * window — so nothing PENDING/CLAIMED/FAILED (still needed for delivery or recovery)
 * is ever touched.
 *
 * It is DESTRUCTIVE and therefore opt-in: the caller MUST pass an explicit retention
 * window; there is no default and it is never run automatically. Deletion is batched
 * (bounded `LIMIT` per statement) so it never takes a long table-wide lock on a large
 * table.
 */
const DEFAULT_BATCH = 5000;
const MAX_BATCH = 50000;

export interface PruneOutboxResult {
  deleted: number;
  batches: number;
  retentionDays: number;
}

export async function prunePublishedOutbox(
  client: DatabaseClient,
  retentionDays: number,
  logger?: AppLogger,
  batchSize = DEFAULT_BATCH,
): Promise<PruneOutboxResult> {
  if (!Number.isInteger(retentionDays) || retentionDays < 1) {
    throw new Error(
      `prunePublishedOutbox requires an explicit retention window of >= 1 day (got ${retentionDays})`,
    );
  }
  const batch = Math.min(Math.max(Math.trunc(batchSize) || DEFAULT_BATCH, 1), MAX_BATCH);

  let deleted = 0;
  let batches = 0;
  // Delete in bounded chunks until a chunk removes fewer than `batch` rows (= done).
  // The (status, published_at) index (migration 030) makes each chunk a range seek.
  for (;;) {
    const res = (await client.query(
      `DELETE FROM outbox_events
       WHERE status = 'PUBLISHED'
         AND published_at IS NOT NULL
         AND published_at < DATE_SUB(NOW(6), INTERVAL ? DAY)
       ORDER BY published_at ASC
       LIMIT ?`,
      [retentionDays, batch],
    )) as unknown as ResultSetHeader;
    const n = res.affectedRows ?? 0;
    deleted += n;
    batches += 1;
    if (n < batch) break;
  }

  logger?.info(
    { retentionDays, deleted, batches },
    `Outbox retention prune finished: deleted ${deleted} PUBLISHED event(s) older than ${retentionDays} day(s).`,
  );
  return { deleted, batches, retentionDays };
}
