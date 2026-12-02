import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for RecoveryService — Punch Log Recovery.
 * DB + WebhookDispatcher are mocked; the real concern is that manual resend is
 * safe (idempotent, never touches originals) and recorded as MANUAL.
 */

const h = vi.hoisted(() => ({
  dispatch: vi.fn(),
  dbQuery: vi.fn(),
}));

vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));
vi.mock('@attendance/integration', () => ({
  WebhookDispatcher: class {
    dispatch = h.dispatch;
  },
}));

const { RecoveryService } = await import('../modules/recovery/recovery.service.js');

/* eslint-disable @typescript-eslint/no-explicit-any */
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const db = { query: h.dbQuery } as any;
/* eslint-enable @typescript-eslint/no-explicit-any */

const INTEGRATION = {
  id: 7,
  organization_id: 1,
  payload_tenant_id: null,
  payload_organization_id: null,
  name: 'HRMS Webhook',
  target_type: 'HRMS_WEBHOOK',
  endpoint_url: 'https://hrms.example.com/webhook',
  auth_type: 'HMAC_SHA256',
  secret_reference: 'ref',
  retry_limit: 5,
  timeout_ms: 10000,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.dbQuery.mockImplementation(async (sql: string) => {
    if (/FROM integrations WHERE id = \?/i.test(sql)) return [INTEGRATION];
    if (/SELECT payload FROM outbox_events WHERE event_id/i.test(sql))
      return [{ payload: JSON.stringify({ eventId: 'x', employeeId: 'EMP-1' }) }];
    if (/COALESCE\(MAX\(attempt_number\)/i.test(sql)) return [{ n: 4 }]; // MAX(3)+1 computed in SQL
    return [];
  });
});

describe('RecoveryService.redeliver', () => {
  it('rejects an empty selection', async () => {
    const svc = new RecoveryService(db, logger);
    await expect(svc.redeliver([], 7, 'admin@x')).rejects.toThrow(/No event ids/);
  });

  it('throws when the target receiver does not exist', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM integrations WHERE id = \?/i.test(sql) ? [] : [],
    );
    const svc = new RecoveryService(db, logger);
    await expect(svc.redeliver(['fp1'], 999, 'admin@x')).rejects.toThrow(/not found/);
  });

  it('resends a found event via the dispatcher and marks it MANUAL with the actor', async () => {
    h.dispatch.mockResolvedValue({
      success: true,
      statusCode: 200,
      latencyMs: 12,
      isRetryable: false,
    });
    const svc = new RecoveryService(db, logger);
    const res = await svc.redeliver(['fp1'], 7, 'admin@techive.local');

    expect(res.summary).toMatchObject({ total: 1, delivered: 1, failed: 0 });
    expect(h.dispatch).toHaveBeenCalledTimes(1);
    const [integration, eventId, _payload, attempt, meta] = h.dispatch.mock.calls[0]!;
    expect(integration.id).toBe(7);
    expect(eventId).toBe('fp1');
    expect(attempt).toBe(4); // MAX(attempt_number)=3 -> next 4
    expect(meta).toEqual({ triggerSource: 'MANUAL', actor: 'admin@techive.local' });
  });

  it('reports a failure (not a throw) when the event is missing from the outbox', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM integrations WHERE id = \?/i.test(sql)) return [INTEGRATION];
      if (/SELECT payload FROM outbox_events/i.test(sql)) return []; // missing
      return [];
    });
    const svc = new RecoveryService(db, logger);
    const res = await svc.redeliver(['ghost'], 7, 'admin@x');
    expect(res.summary).toMatchObject({ total: 1, delivered: 0, failed: 1 });
    expect(res.results[0]!.message).toMatch(/not found in the outbox/);
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('dedupes repeated ids in one request (no double-send)', async () => {
    h.dispatch.mockResolvedValue({
      success: true,
      statusCode: 200,
      latencyMs: 5,
      isRetryable: false,
    });
    const svc = new RecoveryService(db, logger);
    const res = await svc.redeliver(['fp1', 'fp1', 'fp1'], 7, 'admin@x');
    expect(res.summary.total).toBe(1);
    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });
});

describe('RecoveryService.getStats', () => {
  it('aggregates per (event × receiver) delivery records', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/SUM\(g\.has_success\)/i.test(sql))
        return [
          {
            total: 553,
            delivered: 500,
            failed: 30,
            retrying: 5,
            pending: 18,
            never_delivered: 53,
            recovered: 12,
          },
        ];
      return [{ n: 0 }];
    });
    const svc = new RecoveryService(db, logger);
    const s = await svc.getStats();
    expect(s).toEqual({
      totalEvents: 553,
      delivered: 500,
      failed: 30,
      pending: 18,
      retrying: 5,
      neverDelivered: 53,
      manuallyRecovered: 12,
    });
  });
});
