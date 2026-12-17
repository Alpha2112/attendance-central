import { type RowDataPacket } from 'mysql2/promise';
import { type DatabaseClient } from './pool.js';
import { type AppLogger } from '@attendance/logging';

/**
 * Monthly RANGE-partition maintenance for the high-volume log tables (ADR 006 /
 * DB-3). Each table is partitioned by `YEAR(event_date)*100 + MONTH(event_date)`
 * with a trailing `p_future VALUES LESS THAN MAXVALUE` catch-all. Without upkeep,
 * once the last concrete month passes, every insert lands in `p_future` and the
 * benefits of partitioning (pruning, cheap retention drops) are lost.
 *
 * `ensureFuturePartitions` is ADDITIVE and safe to run on a schedule (idempotent).
 * `dropOldPartitions` is DESTRUCTIVE (drops whole months of data) and must be opted
 * into explicitly with a retention window — it is never run automatically.
 */
export const PARTITIONED_TABLES = ['raw_punch_logs', 'attendance_logs', 'device_status_logs'];

const FUTURE_PARTITION = 'p_future';

interface Month {
  year: number;
  month: number; // 1-12
}

function partitionName({ year, month }: Month): string {
  return `p${year}${String(month).padStart(2, '0')}`;
}

/** Upper bound (VALUES LESS THAN) for a month's partition = value of the NEXT month. */
function upperBound({ year, month }: Month): number {
  return month === 12 ? (year + 1) * 100 + 1 : year * 100 + month + 1;
}

function addMonths({ year, month }: Month, delta: number): Month {
  const zero = year * 12 + (month - 1) + delta;
  return { year: Math.floor(zero / 12), month: (zero % 12) + 1 };
}

function assertKnownTable(table: string): void {
  if (!PARTITIONED_TABLES.includes(table)) {
    throw new Error(`Refusing to alter non-partitioned/unknown table: ${table}`);
  }
}

async function existingPartitionNames(client: DatabaseClient, table: string): Promise<Set<string>> {
  const rows = await client.query<RowDataPacket[]>(
    `SELECT PARTITION_NAME AS name FROM information_schema.PARTITIONS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND PARTITION_NAME IS NOT NULL`,
    [table],
  );
  return new Set((rows as Array<{ name: string }>).map((r) => r.name));
}

/**
 * Ensure a partition exists for the current month and each of the next
 * `monthsAhead` months, by reorganizing the `p_future` catch-all. Only months that
 * are genuinely in the future (beyond existing partitions) are added, in ascending
 * order, keeping `p_future` as the trailing MAXVALUE partition. No-op when nothing
 * is missing. Returns the partition names added.
 */
export async function ensureFuturePartitions(
  client: DatabaseClient,
  table: string,
  monthsAhead = 3,
  now: Date = new Date(),
): Promise<{ table: string; added: string[] }> {
  assertKnownTable(table);

  const existing = await existingPartitionNames(client, table);
  const current: Month = { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };

  const targets: Month[] = [];
  for (let i = 0; i <= monthsAhead; i++) targets.push(addMonths(current, i));

  // Missing target months, ascending. (With contiguous monthly partitions these are
  // always future, so REORGANIZE p_future is correct.)
  const missing = targets
    .filter((m) => !existing.has(partitionName(m)))
    .sort((a, b) => a.year * 100 + a.month - (b.year * 100 + b.month));

  if (missing.length === 0 || !existing.has(FUTURE_PARTITION)) {
    return { table, added: [] };
  }

  const newParts = missing
    .map((m) => `  PARTITION ${partitionName(m)} VALUES LESS THAN (${upperBound(m)})`)
    .join(',\n');

  const sql =
    `ALTER TABLE ${table} REORGANIZE PARTITION ${FUTURE_PARTITION} INTO (\n` +
    `${newParts},\n  PARTITION ${FUTURE_PARTITION} VALUES LESS THAN MAXVALUE\n)`;

  await client.query(sql);
  return { table, added: missing.map(partitionName) };
}

/** Runs ensureFuturePartitions across every partitioned table. */
export async function ensureAllFuturePartitions(
  client: DatabaseClient,
  monthsAhead = 3,
  logger?: AppLogger,
  now: Date = new Date(),
): Promise<Array<{ table: string; added: string[] }>> {
  const results: Array<{ table: string; added: string[] }> = [];
  for (const table of PARTITIONED_TABLES) {
    const res = await ensureFuturePartitions(client, table, monthsAhead, now);
    if (res.added.length > 0) {
      logger?.info({ table, added: res.added }, `Added ${res.added.length} partition(s)`);
    }
    results.push(res);
  }
  return results;
}

/**
 * DESTRUCTIVE — drops whole-month partitions older than `retentionMonths`. This
 * permanently deletes that data. Never called automatically; the caller must pass a
 * retention window explicitly. `p_future` and partitions within the window are kept.
 */
export async function dropOldPartitions(
  client: DatabaseClient,
  table: string,
  retentionMonths: number,
  logger?: AppLogger,
  now: Date = new Date(),
): Promise<{ table: string; dropped: string[] }> {
  assertKnownTable(table);
  if (!Number.isInteger(retentionMonths) || retentionMonths < 1) {
    throw new Error('retentionMonths must be a positive integer');
  }

  const current: Month = { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
  const cutoff = addMonths(current, -retentionMonths);
  const cutoffValue = cutoff.year * 100 + cutoff.month; // drop partitions strictly older

  const existing = await existingPartitionNames(client, table);
  const dropable = [...existing]
    .filter((name) => /^p\d{6}$/.test(name))
    .filter((name) => Number(name.slice(1)) < cutoffValue)
    .sort();

  if (dropable.length === 0) return { table, dropped: [] };

  await client.query(`ALTER TABLE ${table} DROP PARTITION ${dropable.join(', ')}`);
  logger?.warn({ table, dropped: dropable, retentionMonths }, 'Dropped old partitions (data deleted)');
  return { table, dropped: dropable };
}
