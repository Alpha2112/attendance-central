import { describe, it, expect, vi } from 'vitest';
import { OutboxDispatcher } from '../outbox/outbox.dispatcher.js';
import { isWebhookDeliveryPaused, pausedOrganizationIds } from '../outbox/delivery-pause.js';
import { type DatabaseClient } from '@attendance/database';
import { type KafkaProducer } from '@attendance/kafka';
import { createLogger } from '@attendance/logging';

const logger = createLogger({ serviceName: 'outbox-routing-test', level: 'silent' });

/**
 * Builds a mock DatabaseClient whose query() returns the given results in order.
 * The dispatcher runs a reaper UPDATE, the paused-organization lookup (none paused
 * here) and a claim UPDATE before SELECTing the claimed rows, so three throwaway
 * results are seeded first — callers keep passing
 * `[[selectedRows], [subscribers], …]` as before.
 */
function mockDbSequence(results: unknown[]): {
  db: DatabaseClient;
  query: ReturnType<typeof vi.fn>;
} {
  const query = vi.fn();
  query.mockResolvedValueOnce([{ affectedRows: 0 }]); // reapStaleClaims()
  query.mockResolvedValueOnce([]); // paused-organization lookup (none paused)
  query.mockResolvedValueOnce([{ affectedRows: 1 }]); // claim UPDATE
  for (const r of results) query.mockResolvedValueOnce(r);
  query.mockResolvedValue([{ affectedRows: 1 }]); // default for trailing UPDATEs
  return { db: { query } as unknown as DatabaseClient, query };
}

const outboxRow = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  event_id: 'evt-1',
  event_type: 'attendance.normalized.v1',
  aggregate_type: 'ATTENDANCE',
  aggregate_id: 'SUP-GSDK-01',
  organization_id: 1,
  payload: JSON.stringify({ deviceId: 'SUP-GSDK-01', punchType: 'OUT', branchId: 5 }),
  status: 'PENDING',
  attempt_count: 0,
  ...overrides,
});

describe('OutboxDispatcher routing', () => {
  it('skips a subscriber whose punchType filter does not match the event', async () => {
    const { db, query } = mockDbSequence([
      [outboxRow()], // pending events
      [
        {
          id: 10,
          organization_id: '1',
          name: 'IN-only HRMS',
          target_type: 'HRMS_WEBHOOK',
          endpoint_url: 'http://127.0.0.1:9/never',
          auth_type: 'HMAC_SHA256',
          retry_limit: 3,
          timeout_ms: 50,
          filter_rules: JSON.stringify({ punchType: ['IN'] }), // event is OUT -> no match
        },
      ],
    ]);

    const result = await new OutboxDispatcher(db, undefined, logger).processBatch(10);

    // With no matching subscriber the event is published, and nothing is delivered.
    expect(result.processed).toBe(1);
    expect(result.succeeded).toBe(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE outbox_events SET status = 'PUBLISHED'"),
      [1],
    );
  });

  it('scopes the subscriber lookup to the event organization', async () => {
    const { db, query } = mockDbSequence([[outboxRow({ organization_id: 7 })], []]);

    await new OutboxDispatcher(db, undefined, logger).processBatch(10);

    // getSubscribers must constrain by organization_id and pass it as a param.
    const subscriberCall = query.mock.calls.find((c) =>
      String(c[0]).includes('FROM integrations i'),
    );
    expect(subscriberCall).toBeDefined();
    expect(String(subscriberCall![0])).toContain('i.organization_id = ?');
    expect(subscriberCall![1]).toContain(7);
  });

  it('leaves the event PENDING when the subscriber lookup fails (no silent publish)', async () => {
    // Reliability guard: a transient subscriber-lookup error must NOT be treated as
    // "zero subscribers" and finalized as published — that would silently drop the
    // event. The row must be left untouched (PENDING) so the next poll retries it.
    const query = vi.fn();
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // reapStaleClaims()
    query.mockResolvedValueOnce([]); // paused-organization lookup (none paused)
    query.mockResolvedValueOnce([{ affectedRows: 1 }]); // claim UPDATE
    query.mockResolvedValueOnce([outboxRow()]); // SELECT claimed rows
    query.mockRejectedValueOnce(new Error('transient db error')); // subscriber lookup FAILS
    query.mockResolvedValue([{ affectedRows: 1 }]); // claim-release UPDATE

    const db = { query } as unknown as DatabaseClient;
    const result = await new OutboxDispatcher(db, undefined, logger).processBatch(10);

    expect(result.processed).toBe(1);
    expect(result.succeeded).toBe(0);
    expect(result.failed).toBe(0);
    expect(result.errored).toBe(1);
    // The event must NOT be finalized (not PUBLISHED, not FAILED)…
    const finalized = query.mock.calls.filter((c) =>
      /status = 'PUBLISHED'|status = 'FAILED'/.test(String(c[0])),
    );
    expect(finalized.length).toBe(0);
    // …and ITS claim (WHERE id = ?, not the reaper's WHERE status='CLAIMED') must be
    // released back to PENDING so it is retried.
    const released = query.mock.calls.some((c) =>
      /SET status = 'PENDING'[^;]*claim_token = NULL[^;]*WHERE id = \?/.test(String(c[0])),
    );
    expect(released).toBe(true);
  });

  it('delivers to a subscriber whose branch filter matches the event', async () => {
    const { db } = mockDbSequence([
      [outboxRow()], // branchId 5
      [
        {
          id: 11,
          organization_id: '1',
          name: 'Branch-5 HRMS',
          target_type: 'HRMS_WEBHOOK',
          endpoint_url: 'http://127.0.0.1:9/failing',
          auth_type: 'HMAC_SHA256',
          retry_limit: 3,
          timeout_ms: 50,
          filter_rules: JSON.stringify({ branchId: 5 }), // matches
        },
      ],
    ]);

    const result = await new OutboxDispatcher(db, undefined, logger).processBatch(10);

    // The endpoint is unreachable, so delivery fails and a retry is scheduled
    // (which proves the subscriber was selected and dispatched, not filtered out).
    expect(result.processed).toBe(1);
    expect(result.failed).toBe(1);
  });
});

describe('OutboxDispatcher dispatch exclusivity (REL-A / ADR-010)', () => {
  it('reaps stale claims, atomically claims a batch, and selects by claim token', async () => {
    // Zero subscribers → the single claimed event is published.
    const { db, query } = mockDbSequence([[outboxRow()], []]);

    await new OutboxDispatcher(db, undefined, logger).processBatch(10);

    const sql = (i: number) => String(query.mock.calls[i]?.[0] ?? '');
    // 0: reaper returns stale CLAIMED rows to PENDING.
    expect(sql(0)).toMatch(/SET status = 'PENDING'[\s\S]*status = 'CLAIMED'[\s\S]*claimed_at </);
    // 1: paused-organization lookup (organizations ⋈ tenants ⟕ subscriptions).
    expect(sql(1)).toMatch(
      /FROM organizations o[\s\S]*JOIN tenants t[\s\S]*LEFT JOIN subscriptions s/,
    );
    // 2: atomic claim marks a batch CLAIMED with a token.
    expect(sql(2)).toMatch(/SET status = 'CLAIMED', claim_token = \?/);
    expect(sql(2)).toMatch(/WHERE status = 'PENDING' AND available_at <= NOW\(6\)/);
    // 3: the select fetches only rows with that token.
    expect(sql(3)).toMatch(/WHERE claim_token = \?/);
    // The claim UPDATE and the SELECT use the SAME token.
    const claimToken = query.mock.calls[2]?.[1]?.[0];
    expect(typeof claimToken).toBe('string');
    expect(query.mock.calls[3]?.[1]?.[0]).toBe(claimToken);
  });

  it('clears the claim when an event is finalized (published)', async () => {
    const { query } = mockDbSequence([[outboxRow()], []]);
    const db = { query } as unknown as DatabaseClient;
    await new OutboxDispatcher(db, undefined, logger).processBatch(10);

    const published = query.mock.calls.find((c) => /status = 'PUBLISHED'/.test(String(c[0])));
    expect(published).toBeDefined();
    expect(String(published![0])).toMatch(/claim_token = NULL, claimed_at = NULL/);
  });
});

describe('OutboxDispatcher subscription pause (expired / webhooks not in plan)', () => {
  const sub = (o: Record<string, unknown> = {}) => ({
    organization_id: 7,
    tenant_id: 70,
    grace_until: null,
    current_period_end: null,
    override_features: null,
    plan_webhooks: 1,
    ...o,
  });

  it('leaves a paused organization out of the claim, so its events stay PENDING', async () => {
    const query = vi.fn();
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // reaper
    query.mockResolvedValueOnce([
      sub({ organization_id: 7, plan_webhooks: 0 }), // downgraded → paused
      sub({ organization_id: 8, current_period_end: new Date(Date.now() - 60_000) }), // expired
      sub({ organization_id: 9 }), // healthy → not paused
    ]);
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // claim
    query.mockResolvedValueOnce([]); // nothing claimed
    const db = { query } as unknown as DatabaseClient;

    const result = await new OutboxDispatcher(db, undefined, logger).processBatch(10);

    const claim = query.mock.calls[2]!;
    expect(String(claim[0])).toMatch(
      /AND \(organization_id IS NULL OR organization_id NOT IN \(\?, \?\)\)/,
    );
    const params = claim[1] as unknown[];
    expect(params.slice(1)).toEqual([7, 8, 10]); // [token, ...paused orgs, limit]
    // No event is finalized: the held backlog is never PUBLISHED or FAILED.
    expect(result.processed).toBe(0);
    expect(
      query.mock.calls.some((c) => /status = 'PUBLISHED'|status = 'FAILED'/.test(String(c[0]))),
    ).toBe(false);
  });

  it('claims normally (no extra filter) when no organization is paused', async () => {
    const { db, query } = mockDbSequence([[outboxRow()], []]);
    await new OutboxDispatcher(db, undefined, logger).processBatch(10);
    expect(String(query.mock.calls[2]![0])).not.toMatch(/NOT IN/);
    expect((query.mock.calls[2]![1] as unknown[]).length).toBe(2); // [token, limit]
  });

  it('claims nothing when the pause lookup fails (no wrongful delivery, no loss)', async () => {
    const query = vi.fn();
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // reaper
    query.mockRejectedValueOnce(new Error('subscriptions lookup failed'));
    const db = { query } as unknown as DatabaseClient;

    await expect(new OutboxDispatcher(db, undefined, logger).processBatch(10)).rejects.toThrow(
      'subscriptions lookup failed',
    );
    expect(query.mock.calls.some((c) => /SET status = 'CLAIMED'/.test(String(c[0])))).toBe(false);
  });
});

describe('OutboxDispatcher pause-lookup fallback', () => {
  const pausedRow = {
    organization_id: 7,
    tenant_id: 70,
    grace_until: null,
    current_period_end: null,
    override_features: null,
    plan_webhooks: 0,
  };

  it('reuses the last good paused set when a later lookup fails briefly', async () => {
    const query = vi.fn();
    const dispatcher = new OutboxDispatcher(
      { query } as unknown as DatabaseClient,
      undefined,
      logger,
    );
    // Poll 1: lookup succeeds → org 7 paused.
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // reaper
    query.mockResolvedValueOnce([pausedRow]); // pause lookup
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // claim
    query.mockResolvedValueOnce([]); // nothing claimed
    await dispatcher.processBatch(10);
    // Poll 2: lookup FAILS → cached set still excludes org 7; delivery keeps running.
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // reaper
    query.mockRejectedValueOnce(new Error('blip')); // pause lookup fails
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // claim
    query.mockResolvedValueOnce([]); // nothing claimed
    await expect(dispatcher.processBatch(10)).resolves.toMatchObject({ processed: 0 });

    const claims = query.mock.calls.filter((c) => /SET status = 'CLAIMED'/.test(String(c[0])));
    expect(claims).toHaveLength(2);
    expect(String(claims[1]![0])).toMatch(/NOT IN \(\?\)/);
    expect((claims[1]![1] as unknown[]).slice(1)).toEqual([7, 10]);
  });

  it('a cached set older than the max age is NOT used — the poll claims nothing', async () => {
    const query = vi.fn();
    const dispatcher = new OutboxDispatcher(
      { query } as unknown as DatabaseClient,
      undefined,
      logger,
    );
    (dispatcher as unknown as { lastPauseRows: unknown }).lastPauseRows = {
      rows: [pausedRow],
      at: Date.now() - OutboxDispatcher.PAUSE_CACHE_MAX_AGE_MS - 1,
    };
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // reaper
    query.mockRejectedValueOnce(new Error('still down'));
    await expect(dispatcher.processBatch(10)).rejects.toThrow('still down');
    expect(query.mock.calls.some((c) => /SET status = 'CLAIMED'/.test(String(c[0])))).toBe(false);
  });

  it('re-applies the rule at the current time: a subscription that expires mid-outage is paused', async () => {
    const query = vi.fn();
    const dispatcher = new OutboxDispatcher(
      { query } as unknown as DatabaseClient,
      undefined,
      logger,
    );
    // Cached 10s ago while org 8 was still within its period (ended 1s ago).
    const expiringRow = {
      ...pausedRow,
      organization_id: 8,
      tenant_id: 80,
      current_period_end: new Date(Date.now() - 1_000),
      plan_webhooks: 1,
    };
    (dispatcher as unknown as { lastPauseRows: unknown }).lastPauseRows = {
      rows: [expiringRow],
      at: Date.now() - 10_000,
    };
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // reaper
    query.mockRejectedValueOnce(new Error('blip')); // pause lookup fails
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // claim
    query.mockResolvedValueOnce([]);
    await dispatcher.processBatch(10);
    const claim = query.mock.calls.find((c) => /SET status = 'CLAIMED'/.test(String(c[0])));
    expect((claim![1] as unknown[]).slice(1)).toEqual([8, 10]);
  });

  it('a malformed lookup result is treated as a failure, not as "nobody paused"', async () => {
    const query = vi.fn();
    const dispatcher = new OutboxDispatcher(
      { query } as unknown as DatabaseClient,
      undefined,
      logger,
    );
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // reaper
    query.mockResolvedValueOnce({}); // not a row set, no cache
    await expect(dispatcher.processBatch(10)).rejects.toThrow(/no row set/);
    expect(query.mock.calls.some((c) => /SET status = 'CLAIMED'/.test(String(c[0])))).toBe(false);
  });
});

describe('isWebhookDeliveryPaused — platform suspension', () => {
  const sub = {
    organization_id: 7,
    tenant_id: 1,
    grace_until: null,
    current_period_end: null,
    override_features: null,
    plan_webhooks: 1,
  };

  it('a SUSPENDED or ARCHIVED tenant is held, whatever its plan', () => {
    expect(isWebhookDeliveryPaused({ ...sub, tenant_status: 'SUSPENDED' })).toBe(true);
    expect(isWebhookDeliveryPaused({ ...sub, tenant_status: 'ARCHIVED' })).toBe(true);
    expect(isWebhookDeliveryPaused({ ...sub, tenant_status: 'ACTIVE' })).toBe(false);
  });

  it('a suspended tenant with NO subscription is held too', () => {
    expect(
      isWebhookDeliveryPaused({
        ...sub,
        plan_webhooks: null,
        has_subscription: 0,
        tenant_status: 'SUSPENDED',
      }),
    ).toBe(true);
  });

  it('an active tenant with no subscription is grandfathered (delivers)', () => {
    expect(
      isWebhookDeliveryPaused({
        ...sub,
        plan_webhooks: null,
        has_subscription: 0,
        tenant_status: 'ACTIVE',
      }),
    ).toBe(false);
  });

  it('reactivation releases the held organization', () => {
    const rows = [
      { ...sub, organization_id: 7, tenant_status: 'SUSPENDED' },
      { ...sub, organization_id: 8, tenant_status: 'ACTIVE' },
    ];
    expect(pausedOrganizationIds(rows)).toEqual([7]);
    rows[0]!.tenant_status = 'ACTIVE';
    expect(pausedOrganizationIds(rows)).toEqual([]);
  });
});

describe('isWebhookDeliveryPaused (mirrors EntitlementsService.resolve)', () => {
  const base = {
    organization_id: 1,
    tenant_id: 1,
    grace_until: null,
    current_period_end: null,
    override_features: null,
    plan_webhooks: 1,
  };
  const now = Date.parse('2026-12-16T12:00:00Z');

  it('active plan with webhooks → delivers', () => {
    expect(isWebhookDeliveryPaused(base, now)).toBe(false);
  });
  it('plan without webhooks (0 or no row) → paused', () => {
    expect(isWebhookDeliveryPaused({ ...base, plan_webhooks: 0 }, now)).toBe(true);
    expect(isWebhookDeliveryPaused({ ...base, plan_webhooks: null }, now)).toBe(true);
  });
  it('override_features wins over the plan (object or JSON string)', () => {
    expect(
      isWebhookDeliveryPaused(
        { ...base, plan_webhooks: 0, override_features: { webhooks: true } },
        now,
      ),
    ).toBe(false);
    expect(isWebhookDeliveryPaused({ ...base, override_features: '{"webhooks":false}' }, now)).toBe(
      true,
    );
    expect(isWebhookDeliveryPaused({ ...base, override_features: { other: true } }, now)).toBe(
      false,
    );
  });
  it('expiry uses grace_until first, then current_period_end', () => {
    const past = new Date(now - 1000);
    const future = new Date(now + 1000);
    expect(isWebhookDeliveryPaused({ ...base, current_period_end: past }, now)).toBe(true);
    expect(
      isWebhookDeliveryPaused({ ...base, current_period_end: past, grace_until: future }, now),
    ).toBe(false);
    expect(
      isWebhookDeliveryPaused({ ...base, grace_until: past, current_period_end: future }, now),
    ).toBe(true);
    expect(isWebhookDeliveryPaused({ ...base, current_period_end: future }, now)).toBe(false);
  });
});

describe('OutboxDispatcher poison-pill cap (REL-C)', () => {
  it('leaves an event PENDING (counting errors) while under the dispatch-error cap', async () => {
    const query = vi.fn();
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // reaper
    query.mockResolvedValueOnce([]); // paused-organization lookup (none paused)
    query.mockResolvedValueOnce([{ affectedRows: 1 }]); // claim
    query.mockResolvedValueOnce([outboxRow({ dispatch_error_count: 0 })]); // SELECT claimed
    query.mockRejectedValueOnce(new Error('transient lookup failure')); // subscriber lookup FAILS
    query.mockResolvedValue([{ affectedRows: 1 }]); // release UPDATE
    const db = { query } as unknown as DatabaseClient;

    const result = await new OutboxDispatcher(db, undefined, logger, 120_000, 5).processBatch(10);

    expect(result.errored).toBe(1);
    // Under the cap: left PENDING with an incremented dispatch_error_count, NOT FAILED.
    const pending = query.mock.calls.find((c) =>
      /SET status = 'PENDING',\s*dispatch_error_count = \?[\s\S]*WHERE id = \?/.test(String(c[0])),
    );
    expect(pending).toBeDefined();
    expect(pending![1]).toEqual([1, 1]); // [dispatch_error_count=1, id=1]
    const failed = query.mock.calls.some((c) => /status = 'FAILED'/.test(String(c[0])));
    expect(failed).toBe(false);
  });

  it('moves a poison-pill event to FAILED + DLQ once the cap is reached', async () => {
    const publish = vi.fn().mockResolvedValue(undefined);
    const kafka = { publish } as unknown as KafkaProducer;
    const query = vi.fn();
    query.mockResolvedValueOnce([{ affectedRows: 0 }]); // reaper
    query.mockResolvedValueOnce([]); // paused-organization lookup (none paused)
    query.mockResolvedValueOnce([{ affectedRows: 1 }]); // claim
    query.mockResolvedValueOnce([outboxRow({ dispatch_error_count: 1 })]); // SELECT claimed (1 prior error)
    query.mockRejectedValueOnce(new Error('permanent lookup failure')); // subscriber lookup FAILS again
    query.mockResolvedValue([{ affectedRows: 1 }]); // finalize UPDATE
    const db = { query } as unknown as DatabaseClient;

    // cap = 2 → this error (1 → 2) hits the cap and the event is dead-lettered.
    const result = await new OutboxDispatcher(db, kafka, logger, 120_000, 2).processBatch(10);

    expect(result.errored).toBe(1);
    const failed = query.mock.calls.find((c) =>
      /SET status = 'FAILED',\s*dispatch_error_count = \?/.test(String(c[0])),
    );
    expect(failed).toBeDefined();
    expect(failed![1]?.[0]).toBe(2); // dispatch_error_count persisted as 2
    // Dead-letter emitted with the poison-pill reason.
    expect(publish).toHaveBeenCalledTimes(1);
    const dlq = publish.mock.calls[0]![0] as { value: { reason: string } };
    expect(dlq.value.reason).toBe('DISPATCH_ERROR_CAP_EXCEEDED');
  });
});

describe('OutboxDispatcher org-less events (never broadcast to tenant receivers)', () => {
  it('an event with no organization only targets receivers that belong to no tenant', async () => {
    const { db, query } = mockDbSequence([[outboxRow({ organization_id: null })], []]);
    const dispatcher = new OutboxDispatcher(db, undefined, logger);
    await dispatcher.processBatch(10);
    const subscriberCall = query.mock.calls.find((c) =>
      String(c[0]).includes('FROM integrations i'),
    );
    expect(String(subscriberCall![0])).toContain('i.tenant_id IS NULL');
    expect(String(subscriberCall![0])).not.toContain('i.organization_id = ?');
  });

  it('an org-scoped event is unchanged: constrained to that organization', async () => {
    const { db, query } = mockDbSequence([[outboxRow({ organization_id: 7 })], []]);
    const dispatcher = new OutboxDispatcher(db, undefined, logger);
    await dispatcher.processBatch(10);
    const subscriberCall = query.mock.calls.find((c) =>
      String(c[0]).includes('FROM integrations i'),
    );
    expect(String(subscriberCall![0])).toContain('i.organization_id = ?');
    expect(String(subscriberCall![0])).not.toContain('i.tenant_id IS NULL');
  });
});

describe('OutboxDispatcher schema gate (poll loop holds dispatch while the DB is behind)', () => {
  type Gate = { schemaGate: () => Promise<boolean>; schemaCheckedAt: number };

  it('holds dispatch (no claim) while the required migration is missing', async () => {
    const query = vi.fn().mockResolvedValue([]); // _schema_migrations lookup: not applied
    const dispatcher = new OutboxDispatcher(
      { query } as unknown as DatabaseClient,
      undefined,
      logger,
    );
    const batch = vi.spyOn(dispatcher, 'processBatch');
    dispatcher.start(60_000);
    await vi.waitFor(() => expect(query).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    dispatcher.stop();
    expect(batch).not.toHaveBeenCalled();
    expect(String(query.mock.calls[0]![0])).toMatch(/_schema_migrations/);
  });

  it('dispatches once the schema is current, and does not re-check afterwards', async () => {
    const query = vi.fn().mockResolvedValue([{ ok: 1 }]);
    const dispatcher = new OutboxDispatcher(
      { query } as unknown as DatabaseClient,
      undefined,
      logger,
    );
    const gate = dispatcher as unknown as Gate;
    expect(await gate.schemaGate()).toBe(true);
    expect(await gate.schemaGate()).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('re-checks a behind schema only after SCHEMA_RECHECK_MS, then resumes', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ok: 1 }]);
    const dispatcher = new OutboxDispatcher(
      { query } as unknown as DatabaseClient,
      undefined,
      logger,
    );
    const gate = dispatcher as unknown as Gate;
    expect(await gate.schemaGate()).toBe(false);
    expect(await gate.schemaGate()).toBe(false); // throttled: no second lookup yet
    expect(query).toHaveBeenCalledTimes(1);
    gate.schemaCheckedAt = Date.now() - OutboxDispatcher.SCHEMA_RECHECK_MS - 1;
    expect(await gate.schemaGate()).toBe(true); // migration landed
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('a failing schema lookup holds dispatch (fail closed)', async () => {
    const query = vi.fn().mockRejectedValue(new Error('db down'));
    const dispatcher = new OutboxDispatcher(
      { query } as unknown as DatabaseClient,
      undefined,
      logger,
    );
    expect(await (dispatcher as unknown as Gate).schemaGate()).toBe(false);
  });
});

describe('Paused receivers HOLD events (never dropped)', () => {
  const sub = (id: number, status: string) => ({
    id,
    status,
    organization_id: '1',
    name: `Receiver ${id}`,
    target_type: 'HRMS_WEBHOOK',
    endpoint_url: 'http://127.0.0.1:9/never',
    auth_type: 'HMAC_SHA256',
    retry_limit: 3,
    timeout_ms: 50,
    filter_rules: null,
  });

  it('the claim skips organizations whose only receivers are paused/pending', async () => {
    const { db, query } = mockDbSequence([[]]);
    await new OutboxDispatcher(db, undefined, logger).processBatch(10);
    const claim = query.mock.calls.find((c) => /SET status = 'CLAIMED'/.test(String(c[0])));
    expect(String(claim![0])).toMatch(/hi\.status IN \('PAUSED', 'PENDING'\)/);
    expect(String(claim![0])).toMatch(/ai\.status = 'ACTIVE'/);
  });

  it('looks up paused receivers too, so their copy is kept', async () => {
    const { db, query } = mockDbSequence([[outboxRow()], []]);
    await new OutboxDispatcher(db, undefined, logger).processBatch(10);
    const lookup = query.mock.calls.find((c) => String(c[0]).includes('FROM integrations i'));
    expect(String(lookup![0])).toMatch(/i\.status IN \('ACTIVE', 'PAUSED', 'PENDING'\)/);
  });

  it('keeps the event PENDING for a paused receiver — not PUBLISHED, no attempt burned', async () => {
    const { db, query } = mockDbSequence([
      [outboxRow()],
      [sub(10, 'PAUSED')], // subscribers
      [], // nothing delivered yet
    ]);
    const result = await new OutboxDispatcher(db, undefined, logger).processBatch(10);

    expect(result).toMatchObject({ processed: 1, held: 1, succeeded: 0, failed: 0 });
    expect(query.mock.calls.some((c) => /status = 'PUBLISHED'/.test(String(c[0])))).toBe(false);
    const hold = query.mock.calls.find((c) => /Held: receiver paused/.test(String(c[0])));
    expect(hold).toBeDefined();
    expect(String(hold![0])).not.toMatch(/attempt_count = attempt_count \+ 1/);
    expect(hold![1]).toEqual([120, 1]);
  });

  it('an active receiver that already got the event is not sent it again; the event waits for the paused one', async () => {
    const { db, query } = mockDbSequence([
      [outboxRow()],
      [sub(10, 'ACTIVE'), sub(11, 'PAUSED')],
      [{ integration_id: 10 }], // receiver 10 already delivered
    ]);
    const result = await new OutboxDispatcher(db, undefined, logger).processBatch(10);

    expect(result.held).toBe(1);
    // No delivery attempt was written for receiver 10 (nothing dispatched).
    expect(query.mock.calls.some((c) => /INSERT INTO delivery_attempts/.test(String(c[0])))).toBe(
      false,
    );
  });

  it('once every receiver has the event it is PUBLISHED without resending', async () => {
    const { db, query } = mockDbSequence([
      [outboxRow()],
      [sub(10, 'ACTIVE')],
      [{ integration_id: 10 }],
    ]);
    const result = await new OutboxDispatcher(db, undefined, logger).processBatch(10);
    expect(result.succeeded).toBe(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE outbox_events SET status = 'PUBLISHED'"),
      [1],
    );
  });

  it('a DISABLED receiver is not returned, so its events are not kept', async () => {
    const { db, query } = mockDbSequence([[outboxRow()], []]);
    await new OutboxDispatcher(db, undefined, logger).processBatch(10);
    const lookup = query.mock.calls.find((c) => String(c[0]).includes('FROM integrations i'));
    expect(String(lookup![0])).not.toMatch(/DISABLED/);
  });
});
