/* eslint-disable @typescript-eslint/no-explicit-any */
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
const { SUBSCRIPTION_OVERRIDE_ACTION } = await import('../modules/entitlements/override-audit.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const db = { query: h.dbQuery } as any;
// Plan checks pass here (no restriction) unless a test sets a violation.
const planOk = { featureViolation: async () => null } as any;

const INTEGRATION = {
  id: 7,
  tenant_id: 100,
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

describe('RecoveryService.redeliver — respects the webhook delivery pause', () => {
  const TENANT = { userId: 5, organizationId: 1, tenantId: 100, scope: 'TENANT' as const };
  const ADMIN_IN_WS = {
    userId: 9,
    organizationId: 1,
    tenantId: 3,
    scope: 'PLATFORM' as const,
    workspaceTenantId: 100,
  };
  const paused = {
    featureViolation: vi.fn(async () => ({
      message: 'Your plan does not include this feature (webhooks).',
      error: 'FEATURE_NOT_IN_PLAN',
      details: { feature: 'webhooks' },
      planCode: 'FREE',
    })),
  };
  const audit = { record: vi.fn() };
  const ownedEvent = () =>
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM integrations WHERE id = \?/i.test(sql)) return [INTEGRATION];
      if (/FROM delivery_attempts da JOIN integrations/i.test(sql)) return [{ 1: 1 }];
      if (/SELECT payload FROM outbox_events/i.test(sql)) return [{ payload: '{}' }];
      if (/COALESCE\(MAX\(attempt_number\)/i.test(sql)) return [{ n: 1 }];
      return [];
    });

  it('a paused tenant (plan without webhooks / expired) cannot resend — 403, nothing sent', async () => {
    ownedEvent();
    const svc = new RecoveryService(db, logger, paused as any, audit as any);
    await expect(svc.redeliver(['evt-1'], 7, 'u', TENANT as any)).rejects.toMatchObject({
      status: 403,
    });
    expect(paused.featureViolation).toHaveBeenCalledWith(100, 'webhooks');
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('a platform admin in the workspace may resend — audited as SUBSCRIPTION_OVERRIDE', async () => {
    ownedEvent();
    h.dispatch.mockResolvedValue({ success: true, statusCode: 200 });
    const svc = new RecoveryService(db, logger, paused as any, audit as any);
    const out = await svc.redeliver(['evt-1'], 7, 'u', ADMIN_IN_WS as any);
    expect(out.summary.delivered).toBe(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: SUBSCRIPTION_OVERRIDE_ACTION,
        resourceId: 'webhooks',
        tenantId: 100,
      }),
    );
  });

  it('a foreign receiver is still 404 before any plan check', async () => {
    h.dbQuery.mockResolvedValue([]);
    const svc = new RecoveryService(db, logger, paused as any, audit as any);
    await expect(svc.redeliver(['evt-1'], 7, 'u', TENANT as any)).rejects.toMatchObject({
      status: 404,
    });
    expect(paused.featureViolation).not.toHaveBeenCalled();
  });
});

describe('RecoveryService.redeliver', () => {
  it('rejects an empty selection', async () => {
    const svc = new RecoveryService(db, logger, planOk);
    await expect(svc.redeliver([], 7, 'admin@x')).rejects.toThrow(/No event ids/);
  });

  it('throws when the target receiver does not exist', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM integrations WHERE id = \?/i.test(sql) ? [] : [],
    );
    const svc = new RecoveryService(db, logger, planOk);
    await expect(svc.redeliver(['fp1'], 999, 'admin@x')).rejects.toThrow(/not found/);
  });

  it('resends a found event via the dispatcher and marks it MANUAL with the actor', async () => {
    h.dispatch.mockResolvedValue({
      success: true,
      statusCode: 200,
      latencyMs: 12,
      isRetryable: false,
    });
    const svc = new RecoveryService(db, logger, planOk);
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
    const svc = new RecoveryService(db, logger, planOk);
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
    const svc = new RecoveryService(db, logger, planOk);
    const res = await svc.redeliver(['fp1', 'fp1', 'fp1'], 7, 'admin@x');
    expect(res.summary.total).toBe(1);
    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });
});

describe('RecoveryService.redeliver — tenant isolation', () => {
  const TENANT = { userId: 1, scope: 'TENANT' as const, tenantId: 100, organizationId: 10 };

  it('refuses to resend an event the tenant does not own (no dispatch)', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM integrations WHERE id = \?/i.test(sql)) return [INTEGRATION]; // owns receiver
      if (/SELECT 1 FROM delivery_attempts da JOIN integrations i/i.test(sql)) return []; // event not owned
      return [];
    });
    const svc = new RecoveryService(db, logger, planOk);
    const res = await svc.redeliver(['foreign-fp'], 7, 'admin@x', TENANT);

    expect(res.summary).toMatchObject({ total: 1, delivered: 0, failed: 1 });
    expect(res.results[0]!.message).toMatch(/not found for this tenant/i);
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('resends an event the tenant owns', async () => {
    h.dispatch.mockResolvedValue({ success: true, statusCode: 200, isRetryable: false });
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM integrations WHERE id = \?/i.test(sql)) return [INTEGRATION];
      if (/SELECT 1 FROM delivery_attempts da JOIN integrations i/i.test(sql)) return [{ '1': 1 }]; // owned
      if (/SELECT payload FROM outbox_events/i.test(sql))
        return [{ payload: JSON.stringify({ eventId: 'fp1' }) }];
      if (/COALESCE\(MAX\(attempt_number\)/i.test(sql)) return [{ n: 2 }];
      return [];
    });
    const svc = new RecoveryService(db, logger, planOk);
    const res = await svc.redeliver(['fp1'], 7, 'admin@x', TENANT);

    expect(res.summary).toMatchObject({ total: 1, delivered: 1, failed: 0 });
    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });
});

describe('RecoveryService.getDelivery — tenant isolation', () => {
  const TENANT = { userId: 1, scope: 'TENANT' as const, tenantId: 100, organizationId: 10 };
  // A platform admin confined to a workspace host (must still prove ownership).
  const PLATFORM_IN_WS = {
    userId: 9,
    scope: 'PLATFORM' as const,
    tenantId: 3,
    organizationId: 1,
    workspaceTenantId: 11,
  };

  it('404s for a tenant with no delivery record for the event', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /SELECT 1 FROM delivery_attempts da JOIN integrations i/i.test(sql) ? [] : [],
    );
    const svc = new RecoveryService(db, logger, planOk);
    await expect(svc.getDelivery('fp1', TENANT)).rejects.toThrow(/No delivery record/i);
  });

  it('404s for a confined platform admin with no delivery record (not bypassed)', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /SELECT 1 FROM delivery_attempts da JOIN integrations i/i.test(sql) ? [] : [],
    );
    const svc = new RecoveryService(db, logger, planOk);
    await expect(svc.getDelivery('fp1', PLATFORM_IN_WS)).rejects.toThrow(/No delivery record/i);
  });

  it('returns detail when the caller owns a delivery record for the event', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/SELECT 1 FROM delivery_attempts da JOIN integrations i/i.test(sql)) return [{ '1': 1 }];
      if (/FROM outbox_events WHERE event_id/i.test(sql))
        return [{ payload: '{}', status: 'PENDING' }];
      if (/FROM delivery_attempts da\s+(INNER|LEFT) JOIN integrations/i.test(sql))
        return [
          { id: 1, integration_id: 7, attempt_number: 1, status: 'FAILED', created_at: new Date() },
        ];
      return [];
    });
    const svc = new RecoveryService(db, logger, planOk);
    const d = await svc.getDelivery('fp1', TENANT);
    expect(d.eventId).toBe('fp1');
    expect(d.attempts).toHaveLength(1);
  });
});

describe('RecoveryService — /recovery page hardening', () => {
  const TENANT = { userId: 1, scope: 'TENANT' as const, tenantId: 100, organizationId: 10 };
  const PLATFORM = { userId: 9, scope: 'PLATFORM' as const, tenantId: 3, organizationId: 1 };
  const historyCall = () =>
    h.dbQuery.mock.calls.find((c) => /SELECT da\.id, da\.integration_id/i.test(String(c[0])));

  it("detail history is limited to the tenant's own receivers", async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /SELECT 1 FROM delivery_attempts da JOIN integrations i/i.test(sql)
        ? [{ '1': 1 }]
        : /FROM outbox_events WHERE event_id/i.test(sql)
          ? [{ payload: '{}', status: 'PUBLISHED' }]
          : [],
    );
    await new RecoveryService(db, logger, planOk).getDelivery('fp1', TENANT);
    const [sql, params] = historyCall()!;
    expect(String(sql)).toMatch(/INNER JOIN integrations/);
    expect(String(sql)).toMatch(/i\.tenant_id/);
    expect(params).toEqual(['fp1', 100]);
  });

  it('an unconfined platform admin still sees the full history', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM outbox_events WHERE event_id/i.test(sql)
        ? [{ payload: '{}', status: 'PUBLISHED' }]
        : [],
    );
    await new RecoveryService(db, logger, planOk).getDelivery('fp1', PLATFORM);
    const [sql, params] = historyCall()!;
    expect(String(sql)).toMatch(/LEFT JOIN integrations/);
    expect(params).toEqual(['fp1']);
  });

  it('rejects more than MAX_REDELIVER_EVENTS (after de-dup) before any lookup', async () => {
    const { MAX_REDELIVER_EVENTS } = await import('../modules/recovery/recovery.service.js');
    const ids = Array.from({ length: MAX_REDELIVER_EVENTS + 1 }, (_, i) => `e${i}`);
    await expect(
      new RecoveryService(db, logger, planOk).redeliver(ids, 7, 'ops@x', TENANT),
    ).rejects.toThrow(/at most 500/);
    expect(h.dbQuery).not.toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('exactly MAX_REDELIVER_EVENTS duplicates collapse and are allowed', async () => {
    h.dispatch.mockResolvedValue({ success: true, statusCode: 200 });
    const ids = Array.from({ length: 600 }, () => 'same');
    const r = await new RecoveryService(db, logger, planOk).redeliver(ids, 7, 'ops@x');
    expect(r.summary.total).toBe(1);
  });

  it('refuses to resend to a REVOKED receiver (nothing sent)', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM integrations WHERE id = \?/i.test(sql)
        ? [{ ...INTEGRATION, setup_status: 'REVOKED' }]
        : [],
    );
    await expect(
      new RecoveryService(db, logger, planOk).redeliver(['e1'], 7, 'ops@x', TENANT),
    ).rejects.toThrow(/revoked/i);
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('a DISABLED receiver is still a valid manual resend target', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM integrations WHERE id = \?/i.test(sql))
        return [{ ...INTEGRATION, setup_status: 'DISABLED' }];
      if (/SELECT payload FROM outbox_events/i.test(sql)) return [{ payload: '{}' }];
      if (/COALESCE\(MAX\(attempt_number\)/i.test(sql)) return [{ n: 1 }];
      return [];
    });
    h.dispatch.mockResolvedValue({ success: true, statusCode: 200 });
    const r = await new RecoveryService(db, logger, planOk).redeliver(['e1'], 7, 'ops@x');
    expect(r.summary.delivered).toBe(1);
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
    const svc = new RecoveryService(db, logger, planOk);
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

describe('RecoveryService.listDeliveries — kept delivery of a deleted punch', () => {
  it('falls back to the outbox payload when the punch row is gone', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/COUNT\(\*\) AS n/i.test(sql)) return [{ n: 1 }];
      if (/g\.event_id, g\.integration_id/i.test(sql))
        return [
          {
            event_id: 'fp1',
            integration_id: 7,
            attempt_count: 2,
            latest_id: 9,
            has_success: 0,
            latest_status: 'FAILED',
            employee_id: null,
            vendor: null,
            punch_type: null,
            punch_time_utc: null,
            device_code: null,
            p_employee_id: 'EMP-9',
            p_vendor: 'HIKVISION',
            p_punch_type: 'IN',
            p_punch_time_utc: '2026-12-01T08:00:00.000Z',
            p_device_code: 'DEV-A',
          },
        ];
      return [];
    });
    const svc = new RecoveryService(db, logger, planOk);
    const out = await svc.listDeliveries({ status: 'all' } as any);
    expect(out.items[0]).toMatchObject({
      status: 'FAILED',
      employeeId: 'EMP-9',
      vendor: 'HIKVISION',
      punchType: 'IN',
      deviceCode: 'DEV-A',
      punchTime: '2026-12-01T08:00:00.000Z',
    });
    const listSql = String(
      h.dbQuery.mock.calls.find((c) => /g\.event_id, g\.integration_id/.test(String(c[0])))![0],
    );
    expect(listSql).toMatch(/LEFT JOIN outbox_events ob ON ob\.event_id = g\.event_id/);
  });
});
