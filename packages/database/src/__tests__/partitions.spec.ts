import { describe, it, expect, vi } from 'vitest';
import { type DatabaseClient } from '../pool.js';
import {
  ensureFuturePartitions,
  dropOldPartitions,
  PARTITIONED_TABLES,
} from '../partitions.js';

/** Mock client: first query() returns the given partition rows, rest return ok. */
function clientWith(partitionNames: string[]): {
  client: DatabaseClient;
  query: ReturnType<typeof vi.fn>;
} {
  const query = vi.fn();
  query.mockResolvedValueOnce(partitionNames.map((name) => ({ name }))); // info_schema SELECT
  query.mockResolvedValue([{ affectedRows: 0 }]); // ALTER …
  return { client: { query } as unknown as DatabaseClient, query };
}

const months2026 = Array.from({ length: 12 }, (_, i) => `p2026${String(i + 1).padStart(2, '0')}`);

describe('ensureFuturePartitions (DB-3, additive)', () => {
  it('adds the missing future months by reorganizing p_future', async () => {
    const { client, query } = clientWith([...months2026, 'p_future']);
    const res = await ensureFuturePartitions(
      client,
      'attendance_logs',
      3,
      new Date('2026-12-15T00:00:00Z'),
    );

    expect(res.added).toEqual(['p202701', 'p202702', 'p202703']);
    const alter = String(query.mock.calls[1]![0]);
    expect(alter).toContain('ALTER TABLE attendance_logs REORGANIZE PARTITION p_future INTO');
    expect(alter).toContain('PARTITION p202701 VALUES LESS THAN (202702)');
    expect(alter).toContain('PARTITION p202703 VALUES LESS THAN (202704)');
    expect(alter).toContain('PARTITION p_future VALUES LESS THAN MAXVALUE');
  });

  it('computes the December→January boundary correctly (not month 13)', async () => {
    const { client, query } = clientWith([...months2026.slice(0, 11), 'p_future']); // up to p202611
    const res = await ensureFuturePartitions(
      client,
      'raw_punch_logs',
      1,
      new Date('2026-11-10T00:00:00Z'),
    );
    expect(res.added).toEqual(['p202612']);
    expect(String(query.mock.calls[1]![0])).toContain('PARTITION p202612 VALUES LESS THAN (202701)');
  });

  it('is a no-op (no ALTER) when the needed months already exist', async () => {
    const { client, query } = clientWith([...months2026, 'p202701', 'p202702', 'p202703', 'p_future']);
    const res = await ensureFuturePartitions(
      client,
      'attendance_logs',
      3,
      new Date('2026-12-15T00:00:00Z'),
    );
    expect(res.added).toEqual([]);
    expect(query).toHaveBeenCalledTimes(1); // only the SELECT, no ALTER
  });

  it('refuses an unknown / non-partitioned table', async () => {
    const { client } = clientWith([]);
    await expect(ensureFuturePartitions(client, 'users', 3)).rejects.toThrow(/unknown table/i);
  });

  it('covers all three partitioned log tables', () => {
    expect(PARTITIONED_TABLES).toEqual(['raw_punch_logs', 'attendance_logs', 'device_status_logs']);
  });
});

describe('dropOldPartitions (DB-3, destructive, opt-in)', () => {
  it('drops only whole-month partitions older than the retention window', async () => {
    const old = ['p202501', 'p202502', 'p202511'];
    const { client, query } = clientWith([...old, ...months2026, 'p_future']);
    const res = await dropOldPartitions(
      client,
      'attendance_logs',
      12, // keep 12 months
      undefined,
      new Date('2026-12-15T00:00:00Z'), // cutoff = 2025-12 → drop < 202512
    );
    expect(res.dropped).toEqual(['p202501', 'p202502', 'p202511']);
    const alter = String(query.mock.calls[1]![0]);
    expect(alter).toContain('DROP PARTITION p202501, p202502, p202511');
    expect(alter).not.toContain('p_future');
  });

  it('rejects a non-positive retention window', async () => {
    const { client } = clientWith([]);
    await expect(dropOldPartitions(client, 'attendance_logs', 0)).rejects.toThrow(/positive integer/i);
  });
});
