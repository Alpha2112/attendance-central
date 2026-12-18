import { describe, it, expect, vi } from 'vitest';
import { type DatabaseClient } from '../pool.js';
import { prunePublishedOutbox } from '../outbox-maintenance.js';

/** Mock client returning the given per-DELETE affectedRows counts, in order. */
function clientWithDeletes(counts: number[]): {
  client: DatabaseClient;
  query: ReturnType<typeof vi.fn>;
} {
  // DatabaseClient.query returns the ResultSetHeader directly (it destructures the
  // [result] tuple from mysql2), so the mock resolves the header object, not a tuple.
  const query = vi.fn();
  for (const n of counts) query.mockResolvedValueOnce({ affectedRows: n });
  query.mockResolvedValue({ affectedRows: 0 });
  return { client: { query } as unknown as DatabaseClient, query };
}

describe('prunePublishedOutbox (REL-D, destructive, opt-in)', () => {
  it('requires an explicit retention window of >= 1 day', async () => {
    const { client } = clientWithDeletes([]);
    await expect(prunePublishedOutbox(client, 0)).rejects.toThrow(/retention/i);
    await expect(prunePublishedOutbox(client, -1)).rejects.toThrow(/retention/i);
    // @ts-expect-error — guard also rejects a non-integer at runtime
    await expect(prunePublishedOutbox(client, 1.5)).rejects.toThrow(/retention/i);
  });

  it('deletes only PUBLISHED rows older than the retention window', async () => {
    const { client, query } = clientWithDeletes([10]); // one short batch → done
    const res = await prunePublishedOutbox(client, 30, undefined, 5000);

    expect(res).toEqual({ deleted: 10, batches: 1, retentionDays: 30 });
    const sql = String(query.mock.calls[0]![0]);
    expect(sql).toMatch(/DELETE FROM outbox_events/);
    expect(sql).toContain("status = 'PUBLISHED'");
    expect(sql).toContain('published_at < DATE_SUB(NOW(6), INTERVAL ? DAY)');
    expect(sql).toContain('LIMIT ?');
    // retentionDays + batch size are passed as params.
    expect(query.mock.calls[0]![1]).toEqual([30, 5000]);
  });

  it('keeps deleting in batches until a batch is short, then stops', async () => {
    // Two full batches (size 2) then a short one → 3 DELETEs total.
    const { client, query } = clientWithDeletes([2, 2, 1]);
    const res = await prunePublishedOutbox(client, 7, undefined, 2);

    expect(res.deleted).toBe(5);
    expect(res.batches).toBe(3);
    const deleteCalls = query.mock.calls.filter((c) => /DELETE FROM outbox_events/.test(String(c[0])));
    expect(deleteCalls.length).toBe(3);
  });
});
