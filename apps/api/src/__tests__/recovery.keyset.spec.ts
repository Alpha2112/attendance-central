import { describe, it, expect, vi } from 'vitest';
import { RecoveryService } from '../modules/recovery/recovery.service.js';
import { type DatabaseClient } from '@attendance/database';

/** Minimal logger stub (RecoveryService + its WebhookDispatcher only log). */
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
/** Plan checks pass (no restriction) — subscription enforcement has its own spec. */
const planOk = { featureViolation: async () => null } as never;

const pageRow = (latestId: number) => ({
  event_id: `evt-${latestId}`,
  integration_id: 1,
  attempt_count: 2,
  last_attempt_at: '2026-12-10 09:00:00.000000',
  latest_id: latestId,
  has_success: 0,
  manual_recovered: 0,
  latest_status: 'FAILED',
  latest_http: 500,
  latest_error: 'boom',
  latest_trigger: 'AUTOMATIC',
  receiver_name: 'HRMS',
  receiver_url: 'http://x',
  receiver_status: 'ACTIVE',
  employee_id: 'EMP-1',
  vendor: 'HIKVISION',
  punch_type: 'IN',
  punch_time_utc: null,
  device_code: 'DEV-1',
  mapping_metadata: null,
});

/** db.query mock: first call = COUNT, second = the page rows. */
function mockDb(total: number, rows: unknown[]) {
  const query = vi.fn();
  query.mockResolvedValueOnce([{ n: total }]); // count
  query.mockResolvedValueOnce(rows); // page
  return { db: { query } as unknown as DatabaseClient, query };
}

describe('RecoveryService.listDeliveries keyset pagination (DB-1)', () => {
  it('uses a keyset seek (no OFFSET) and returns nextCursor when a cursor is supplied', async () => {
    const { db, query } = mockDb(100, [pageRow(50), pageRow(42)]);
    const svc = new RecoveryService(db, logger, planOk);

    const res = await svc.listDeliveries({ limit: 2, cursorId: 60 });

    expect(res.total).toBe(100);
    expect(res.items).toHaveLength(2);
    // A full page → there is a next page, cursor = smallest latest_id returned.
    expect(res.nextCursor).toEqual({ id: 42 });

    const pageSql = String(query.mock.calls[1]![0]);
    expect(pageSql).toContain('g.latest_id < ?');
    expect(pageSql).toContain('ORDER BY g.latest_id DESC');
    expect(pageSql).not.toContain('OFFSET');
    // The cursor value is bound; the count query is NOT narrowed by the cursor.
    expect(query.mock.calls[1]![1]).toContain(60);
    expect(String(query.mock.calls[0]![0])).not.toContain('g.latest_id < ?');
  });

  it('falls back to OFFSET and nextCursor=null when no cursor and the page is not full', async () => {
    const { db, query } = mockDb(1, [pageRow(7)]);
    const svc = new RecoveryService(db, logger, planOk);

    const res = await svc.listDeliveries({ limit: 50 }); // 1 row < limit → last page

    expect(res.nextCursor).toBeNull();
    const pageSql = String(query.mock.calls[1]![0]);
    expect(pageSql).toContain('LIMIT ? OFFSET ?');
    expect(pageSql).not.toContain('g.latest_id < ?');
  });
});
