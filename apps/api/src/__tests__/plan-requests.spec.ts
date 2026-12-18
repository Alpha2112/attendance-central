/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';

/**
 * Tenant plan-request & platform-approval workflow.
 *  - a request is created PENDING and NEVER changes the plan; conflicting open
 *    requests are rejected; tenant actions are confined to the caller's tenant;
 *  - only a platform admin may list-all / approve / reject / request-info;
 *  - approval transactionally applies the plan (subscription upsert); reject does
 *    not touch the subscription and requires a comment; decisions can't double-fire.
 */

const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  cxQuery: vi.fn(),
  audit: vi.fn(),
  send: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  runInTransaction: async (_db: unknown, op: (cx: unknown) => Promise<unknown>) =>
    op({ query: h.cxQuery }),
}));

const { PlanRequestsService } = await import('../modules/plans/plan-requests.service.js');

const db = { query: h.dbQuery } as any;
const audit = { record: h.audit } as any;
const mailer = { url: (p: string) => `http://x${p}`, send: h.send } as any;
const svc = () => new PlanRequestsService(db, audit, mailer);

const base = { email: 'a@b.c', fullName: 'A', roles: ['x'], permissions: [], organizationId: 10 };
const TENANT = { ...base, id: 2, tenantId: 100, scope: 'TENANT' as const };
const PLATFORM = { ...base, id: 1, tenantId: 3, scope: 'PLATFORM' as const };

beforeEach(() => vi.clearAllMocks());

describe('PlanRequestsService.create — tenant', () => {
  it('requires a plan', async () => {
    await expect(svc().create(TENANT as any, {})).rejects.toThrow(BadRequestException);
  });

  it('rejects a second open request', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM plans WHERE id/i.test(sql)) return [{ id: 2, code: 'PRO', price_monthly: 49 }];
      if (/FROM plan_requests WHERE tenant_id/i.test(sql)) return [{ id: 9 }]; // open exists
      return [];
    });
    await expect(svc().create(TENANT as any, { planId: 2 })).rejects.toThrow(
      /in-progress plan request/i,
    );
  });

  it('creates a PENDING request and classifies an upgrade, scoped to the tenant', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM plans WHERE id/i.test(sql))
        return [{ id: 3, code: 'ENTERPRISE', price_monthly: 199 }];
      if (/FROM plan_requests WHERE tenant_id/i.test(sql)) return []; // none open
      if (/FROM subscriptions s/i.test(sql)) return [{ plan_id: 2, price_monthly: 49 }]; // current PRO
      if (/INSERT INTO plan_requests/i.test(sql)) return { insertId: 7 };
      return [];
    });
    const out = await svc().create(TENANT as any, { planId: 3, reason: 'growing' });
    expect(out).toMatchObject({ id: 7, status: 'PENDING', kind: 'UPGRADE' });
    const insert = h.dbQuery.mock.calls.find((c) => /INSERT INTO plan_requests/i.test(c[0]))!;
    expect(insert[1][0]).toBe(100); // tenant_id
    expect(insert[1][4]).toBe('UPGRADE'); // kind
    // No subscription write on create — the plan does not change.
    expect(h.dbQuery.mock.calls.every((c) => !/INSERT INTO subscriptions/i.test(c[0]))).toBe(true);
  });
});

describe('PlanRequestsService — tenant history & withdraw', () => {
  it('listMine is scoped to the caller tenant', async () => {
    h.dbQuery.mockResolvedValue([]);
    await svc().listMine(TENANT as any);
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(sql).toMatch(/WHERE pr\.tenant_id = \?/i);
    expect(params).toEqual([100]);
  });

  it('withdraw only affects the caller tenant’s open request', async () => {
    h.dbQuery.mockResolvedValue({ affectedRows: 1 });
    const out = await svc().withdraw(TENANT as any, 5);
    expect(out).toEqual({ ok: true });
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(sql).toMatch(/UPDATE plan_requests SET status = 'WITHDRAWN'/i);
    expect(params).toEqual([5, 100, 'PENDING', 'UNDER_REVIEW', 'MORE_INFO', 'INFO_SUBMITTED']);
  });

  it('withdraw of a non-open/foreign request fails', async () => {
    h.dbQuery.mockResolvedValue({ affectedRows: 0 });
    await expect(svc().withdraw(TENANT as any, 5)).rejects.toThrow(BadRequestException);
  });
});

describe('PlanRequestsService — platform authorization', () => {
  it('a tenant cannot list all requests', async () => {
    await expect(svc().listAll(TENANT as any, {})).rejects.toThrow(ForbiddenException);
  });
  it('a tenant cannot approve', async () => {
    await expect(svc().approve(TENANT as any, 1)).rejects.toThrow(ForbiddenException);
  });
  it('a tenant cannot reject', async () => {
    await expect(svc().reject(TENANT as any, 1, 'no')).rejects.toThrow(ForbiddenException);
  });
});

describe('PlanRequestsService — platform decisions', () => {
  const openReq = {
    id: 1,
    tenant_id: 100,
    requested_plan_id: 3,
    requested_plan: 'ENTERPRISE',
    status: 'PENDING',
    billing_cycle: 'MONTHLY',
  };

  it('approve transactionally applies the plan (subscription upsert) and audits', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM plan_requests pr/i.test(sql) ? [openReq] : [],
    );
    h.cxQuery.mockResolvedValue([{ affectedRows: 1 }]);
    const out = await svc().approve(PLATFORM as any, 1, 'approved');
    expect(out).toMatchObject({ status: 'APPROVED' });
    // The transaction updated the request AND upserted the subscription.
    expect(
      h.cxQuery.mock.calls.some((c) => /UPDATE plan_requests SET status = 'APPROVED'/i.test(c[0])),
    ).toBe(true);
    expect(h.cxQuery.mock.calls.some((c) => /INSERT INTO subscriptions/i.test(c[0]))).toBe(true);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PLAN_REQUEST_APPROVED', tenantId: 100 }),
    );
  });

  it('approve of an already-decided request is rejected (no plan change)', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM plan_requests pr/i.test(sql) ? [{ ...openReq, status: 'APPROVED' }] : [],
    );
    await expect(svc().approve(PLATFORM as any, 1)).rejects.toThrow(BadRequestException);
    expect(h.cxQuery).not.toHaveBeenCalled();
  });

  it('approve is race-safe: a 0-row guarded update rolls back (no subscription write)', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM plan_requests pr/i.test(sql) ? [openReq] : [],
    );
    h.cxQuery.mockResolvedValue([{ affectedRows: 0 }]); // lost the race
    await expect(svc().approve(PLATFORM as any, 1)).rejects.toThrow(BadRequestException);
    expect(h.cxQuery.mock.calls.some((c) => /INSERT INTO subscriptions/i.test(c[0]))).toBe(false);
  });

  it('reject requires a comment and never touches the subscription', async () => {
    await expect(svc().reject(PLATFORM as any, 1)).rejects.toThrow(/comment is required/i);
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM plan_requests pr/i.test(sql) ? [openReq] : { affectedRows: 1 },
    );
    const out = await svc().reject(PLATFORM as any, 1, 'not now');
    expect(out).toMatchObject({ status: 'REJECTED' });
    expect(h.dbQuery.mock.calls.every((c) => !/INSERT INTO subscriptions/i.test(c[0]))).toBe(true);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PLAN_REQUEST_REJECTED' }),
    );
  });

  it('request-info keeps the request open with a comment', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM plan_requests pr/i.test(sql) ? [openReq] : { affectedRows: 1 },
    );
    const out = await svc().requestInfo(PLATFORM as any, 1, 'need headcount');
    expect(out).toMatchObject({ status: 'MORE_INFO' });
  });

  it('approve works from INFO_SUBMITTED (admin-open state)', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM plan_requests pr/i.test(sql) ? [{ ...openReq, status: 'INFO_SUBMITTED' }] : [],
    );
    h.cxQuery.mockResolvedValue([{ affectedRows: 1 }]);
    const out = await svc().approve(PLATFORM as any, 1);
    expect(out).toMatchObject({ status: 'APPROVED' });
  });

  it('start-review moves a request to UNDER_REVIEW', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM plan_requests pr/i.test(sql)
        ? [{ ...openReq, status: 'UNDER_REVIEW' }]
        : { affectedRows: 1 },
    );
    const out = await svc().startReview(PLATFORM as any, 1);
    expect(out).toMatchObject({ status: 'UNDER_REVIEW' });
    const [sql] = h.dbQuery.mock.calls[0]!;
    expect(sql).toMatch(/status IN \('PENDING','INFO_SUBMITTED'\)/i);
  });

  it('start-review is platform-only', async () => {
    await expect(svc().startReview(TENANT as any, 1)).rejects.toThrow(ForbiddenException);
  });
});

describe('PlanRequestsService — billing-mode validation', () => {
  it('blocks requesting the plan the tenant is already actively on', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM plans WHERE id/i.test(sql)) return [{ id: 2, code: 'PRO', price_monthly: 49 }];
      if (/FROM subscriptions s/i.test(sql))
        return [{ plan_id: 2, sub_status: 'ACTIVE', plan_code: 'PRO', price_monthly: 49 }];
      return [];
    });
    await expect(svc().create(TENANT as any, { planId: 2 })).rejects.toThrow(
      /already on the PRO plan/i,
    );
    // No request row written.
    expect(h.dbQuery.mock.calls.every((c) => !/INSERT INTO plan_requests/i.test(c[0]))).toBe(true);
  });

  it('allows requesting the same plan if the active subscription has lapsed', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM plans WHERE id/i.test(sql)) return [{ id: 2, code: 'PRO', price_monthly: 49 }];
      if (/FROM subscriptions s/i.test(sql))
        return [{ plan_id: 2, sub_status: 'EXPIRED', plan_code: 'PRO', price_monthly: 49 }];
      if (/FROM plan_requests WHERE tenant_id/i.test(sql)) return [];
      if (/INSERT INTO plan_requests/i.test(sql)) return { insertId: 11 };
      return [];
    });
    const out = await svc().create(TENANT as any, { planId: 2 });
    expect(out).toMatchObject({ id: 11, status: 'PENDING' });
  });

  // Real data: a lapsed subscription keeps status ACTIVE; only its dates say it ended.
  const subRow = (end: Date, grace: Date | null) => ({
    plan_id: 2,
    sub_status: 'ACTIVE',
    current_period_end: end,
    grace_until: grace,
    plan_code: 'PRO',
    price_monthly: 49,
  });
  const route = (row: Record<string, unknown>) =>
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM plans WHERE id/i.test(sql)) return [{ id: 2, code: 'PRO', price_monthly: 49 }];
      if (/FROM subscriptions s/i.test(sql)) return [row];
      if (/FROM plan_requests WHERE tenant_id/i.test(sql)) return [];
      if (/INSERT INTO plan_requests/i.test(sql)) return { insertId: 12 };
      return [];
    });
  const day = 864e5;

  it('an ACTIVE row whose period and grace have ended can be renewed (kind RENEWAL)', async () => {
    route(subRow(new Date(Date.now() - 30 * day), new Date(Date.now() - 20 * day)));
    const out = await svc().create(TENANT as any, { planId: 2 });
    expect(out).toMatchObject({ id: 12, status: 'PENDING', kind: 'RENEWAL' });
  });

  it('still in grace counts as on the plan — no request needed', async () => {
    route(subRow(new Date(Date.now() - 2 * day), new Date(Date.now() + 5 * day)));
    await expect(svc().create(TENANT as any, { planId: 2 })).rejects.toThrow(
      /already on the PRO plan/i,
    );
  });
});

describe('PlanRequestsService — additional-information round-trip', () => {
  it('tenant respondInfo moves MORE_INFO → INFO_SUBMITTED and stores the response', async () => {
    h.dbQuery.mockResolvedValue({ affectedRows: 1 });
    const out = await svc().respondInfo(TENANT as any, 5, 'We now have 30 staff.');
    expect(out).toMatchObject({ status: 'INFO_SUBMITTED' });
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(sql).toMatch(/SET status = 'INFO_SUBMITTED', info_response = \?/i);
    expect(sql).toMatch(/tenant_id = \? AND status = 'MORE_INFO'/i);
    expect(params).toEqual(['We now have 30 staff.', 5, 100]);
  });

  it('respondInfo requires a message', async () => {
    await expect(svc().respondInfo(TENANT as any, 5, '   ')).rejects.toThrow(
      /requested information/i,
    );
  });

  it('respondInfo fails when the request is not awaiting info', async () => {
    h.dbQuery.mockResolvedValue({ affectedRows: 0 });
    await expect(svc().respondInfo(TENANT as any, 5, 'info')).rejects.toThrow(
      /not awaiting your information/i,
    );
  });
});
