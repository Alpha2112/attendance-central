/* eslint-disable @typescript-eslint/no-explicit-any */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';

/**
 * /billing page hardening (B1–B7):
 *  B1 billing.view / billing.manage on every tenant billing endpoint;
 *  B2 only public + ACTIVE plans are visible / purchasable / requestable;
 *  B3 payment + activation code never lift a platform suspension;
 *  B4 fulfilment + redemption are atomic (roll back together);
 *  B5 only a PENDING payment can be completed;
 *  B6 payment audits carry the tenant id.
 */

const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  txQuery: vi.fn(),
  audit: vi.fn(),
  tx: { committed: 0, rolledBack: 0 },
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  bindToConnection: () => ({ query: h.txQuery }),
  runInTransaction: async (_db: unknown, fn: (c: unknown) => Promise<unknown>) => {
    try {
      const out = await fn({});
      h.tx.committed++;
      return out;
    } catch (e) {
      h.tx.rolledBack++;
      throw e;
    }
  },
}));

const { PaymentsService } = await import('../modules/payments/payments.service.js');
const { PaymentsController } = await import('../modules/payments/payments.controller.js');
const { ActivationCodesService } =
  await import('../modules/activation-codes/activation-codes.service.js');
const { ActivationCodesController } =
  await import('../modules/activation-codes/activation-codes.controller.js');
const { PlanRequestsService } = await import('../modules/plans/plan-requests.service.js');
const { PlanRequestsController } = await import('../modules/plans/plan-requests.controller.js');
const { PlansService, isPurchasablePlan } = await import('../modules/plans/plans.service.js');
const { selfServiceActivationSql, isSelfServiceBlocked } =
  await import('../modules/payments/tenant-activation.js');
const { PERMISSIONS_KEY } = await import('../modules/auth/decorators.js');

const db = { query: h.dbQuery } as any;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
const audit = { record: h.audit } as any;
const mailer = {} as any;

const base = {
  email: 'a@b.c',
  fullName: 'A',
  status: 'ACTIVE',
  roles: [],
  permissions: [],
  organizationId: 1,
};
const TENANT = { ...base, id: 2, tenantId: 100, scope: 'TENANT' as const } as any;
const PLATFORM = { ...base, id: 1, tenantId: 3, scope: 'PLATFORM' as const } as any;

const PUBLIC_PLAN = {
  id: 2,
  code: 'PRO',
  price_monthly: 49,
  price_annual: 490,
  currency: 'ETB',
  is_public: 1,
  status: 'ACTIVE',
};

beforeEach(() => {
  vi.clearAllMocks();
  h.tx.committed = 0;
  h.tx.rolledBack = 0;
});

const perms = (ctrl: any, method: string) =>
  Reflect.getMetadata(PERMISSIONS_KEY, ctrl.prototype[method]);

describe('B1 — billing permissions on tenant endpoints', () => {
  it('payments: view = billing.view, change = billing.manage', () => {
    expect(perms(PaymentsController, 'providers')).toEqual(['billing.view']);
    expect(perms(PaymentsController, 'me')).toEqual(['billing.view']);
    expect(perms(PaymentsController, 'status')).toEqual(['billing.view']);
    expect(perms(PaymentsController, 'initiate')).toEqual(['billing.manage']);
    expect(perms(PaymentsController, 'confirm')).toEqual(['billing.manage']);
  });

  it('plan requests: history = billing.view; create/withdraw/respond = billing.manage', () => {
    expect(perms(PlanRequestsController, 'mine')).toEqual(['billing.view']);
    expect(perms(PlanRequestsController, 'create')).toEqual(['billing.manage']);
    expect(perms(PlanRequestsController, 'withdraw')).toEqual(['billing.manage']);
    expect(perms(PlanRequestsController, 'respond')).toEqual(['billing.manage']);
    // Platform decisions are unchanged.
    expect(perms(PlanRequestsController, 'approve')).toEqual(['subscriptions.manage']);
  });

  it('activation codes: history = billing.view; redeem = billing.manage', () => {
    expect(perms(ActivationCodesController, 'mine')).toEqual(['billing.view']);
    expect(perms(ActivationCodesController, 'redeem')).toEqual(['billing.manage']);
  });
});

describe('B2 — only public, active plans are self-service', () => {
  it('isPurchasablePlan', () => {
    expect(isPurchasablePlan(PUBLIC_PLAN)).toBe(true);
    expect(isPurchasablePlan({ ...PUBLIC_PLAN, is_public: 0 })).toBe(false);
    expect(isPurchasablePlan({ ...PUBLIC_PLAN, status: 'ARCHIVED' })).toBe(false);
  });

  it('checkout of a hidden plan is a 404 (and nothing is created)', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM plans WHERE id/.test(sql) ? [{ ...PUBLIC_PLAN, is_public: 0 }] : [],
    );
    await expect(
      new PaymentsService(db, logger, audit).initiate(TENANT, { planId: 2, provider: 'MOCK' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(h.dbQuery.mock.calls.some((c) => /INSERT INTO payments/.test(c[0]))).toBe(false);
  });

  it('checkout of an archived plan is a 404', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM plans WHERE id/.test(sql) ? [{ ...PUBLIC_PLAN, status: 'ARCHIVED' }] : [],
    );
    await expect(
      new PaymentsService(db, logger, audit).initiate(TENANT, { planId: 2, provider: 'MOCK' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a plan request only matches public, active plans', async () => {
    h.dbQuery.mockResolvedValue([]);
    await expect(
      new PlanRequestsService(db, audit, mailer).create(TENANT, { planId: 2 } as any),
    ).rejects.toBeInstanceOf(NotFoundException);
    const planSql = String(h.dbQuery.mock.calls[0]![0]);
    expect(planSql).toMatch(/status = \?/);
    expect(planSql).toMatch(/is_public = 1/);
  });

  it('GET /plans/:id hides a private plan from tenants, not from the platform', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM plans WHERE id/.test(sql) ? [{ ...PUBLIC_PLAN, is_public: 0 }] : [],
    );
    const svc = new PlansService(db);
    await expect(svc.get(2, TENANT)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.get(2, PLATFORM)).resolves.toMatchObject({ code: 'PRO', isPublic: false });
    // Internal (platform-asserted) calls see every plan.
    await expect(svc.get(2)).resolves.toMatchObject({ code: 'PRO' });
  });
});

describe('B3 — self-service never lifts a platform suspension', () => {
  it('activation SQL only moves PENDING → ACTIVE', () => {
    const sql = selfServiceActivationSql('PAYMENT');
    expect(sql).toMatch(/WHEN status = 'PENDING' THEN 'ACTIVE'/);
    expect(sql).not.toMatch(/SUSPENDED/);
  });

  it('verification_status is assigned LAST (MySQL evaluates SET left to right)', () => {
    const sql = selfServiceActivationSql('CODE');
    expect(sql.indexOf('verification_status = CASE')).toBeGreaterThan(
      sql.indexOf('verification_method = CASE'),
    );
    expect(sql.indexOf('verification_status = CASE')).toBeGreaterThan(
      sql.indexOf('verified_at = CASE'),
    );
  });

  it('isSelfServiceBlocked', () => {
    expect(isSelfServiceBlocked('SUSPENDED')).toBe(true);
    expect(isSelfServiceBlocked('archived')).toBe(true);
    expect(isSelfServiceBlocked('PENDING')).toBe(false);
    expect(isSelfServiceBlocked('ACTIVE')).toBe(false);
  });

  it('a suspended workspace cannot start a checkout', async () => {
    h.dbQuery.mockImplementation(async (sql: string) =>
      /SELECT status FROM tenants/.test(sql) ? [{ status: 'SUSPENDED' }] : [PUBLIC_PLAN],
    );
    await expect(
      new PaymentsService(db, logger, audit).initiate(TENANT, { planId: 2, provider: 'MOCK' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.dbQuery.mock.calls.some((c) => /INSERT INTO payments/.test(c[0]))).toBe(false);
  });

  it('a workspace suspended after checkout: confirm rolls back, plan unchanged', async () => {
    h.dbQuery.mockResolvedValue([
      { id: 9, tx_ref: 'TX', tenant_id: 100, simulated: 1, status: 'PENDING', plan_id: 2 },
    ]);
    h.txQuery.mockImplementation(async (sql: string) => {
      if (/UPDATE payments SET status = 'SUCCESS'/.test(sql)) return { affectedRows: 1 };
      if (/SELECT status FROM tenants/.test(sql)) return [{ status: 'SUSPENDED' }];
      return [];
    });
    await expect(
      new PaymentsService(db, logger, audit).confirmSimulated(TENANT, 'TX', 'success'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.tx.rolledBack).toBe(1);
    expect(h.txQuery.mock.calls.some((c) => /INSERT INTO subscriptions/.test(c[0]))).toBe(false);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('a suspended workspace cannot redeem; the code is not consumed', async () => {
    h.dbQuery.mockResolvedValue([{ id: 5, tenant_id: 100, code_prefix: 'ABCD', plan_id: 2 }]);
    h.txQuery.mockImplementation(async (sql: string) =>
      /SELECT status FROM tenants/.test(sql) ? [{ status: 'SUSPENDED' }] : { affectedRows: 1 },
    );
    await expect(
      new ActivationCodesService(db, audit, mailer).redeem(TENANT, 'ABCD-1234'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.tx.rolledBack).toBe(1);
    // The suspension check ran before the code was marked REDEEMED.
    expect(h.txQuery.mock.calls.some((c) => /SET status = 'REDEEMED'/.test(c[0]))).toBe(false);
  });
});

describe('B4/B5/B6 — atomic fulfilment, PENDING only, tenant-stamped audit', () => {
  const fulfilTx = () =>
    h.txQuery.mockImplementation(async (sql: string) => {
      if (/UPDATE payments SET status = 'SUCCESS'/.test(sql)) return { affectedRows: 1 };
      if (/SELECT status FROM tenants/.test(sql)) return [{ status: 'ACTIVE' }];
      if (/SELECT code FROM plans/.test(sql)) return [{ code: 'PRO' }];
      return { affectedRows: 1 };
    });

  it('payment, subscription, tenant and invoice are written in ONE transaction', async () => {
    h.dbQuery.mockResolvedValue([
      {
        id: 9,
        tx_ref: 'TX',
        tenant_id: 100,
        simulated: 1,
        status: 'PENDING',
        plan_id: 2,
        amount: 49,
        currency: 'ETB',
      },
    ]);
    fulfilTx();
    const out = await new PaymentsService(db, logger, audit).confirmSimulated(
      TENANT,
      'TX',
      'success',
    );
    expect(out).toEqual({ txRef: 'TX', status: 'SUCCESS' });
    expect(h.tx.committed).toBe(1);
    const sqls = h.txQuery.mock.calls.map((c) => String(c[0]));
    expect(
      sqls.some((s) => /UPDATE payments SET status = 'SUCCESS'.*status = 'PENDING'/s.test(s)),
    ).toBe(true);
    expect(sqls.some((s) => /INSERT INTO subscriptions/.test(s))).toBe(true);
    expect(sqls.some((s) => /UPDATE tenants/.test(s))).toBe(true);
    expect(sqls.some((s) => /INSERT INTO invoices/.test(s))).toBe(true);
    // Nothing outside the transaction writes billing state.
    expect(h.dbQuery.mock.calls.some((c) => /INSERT|UPDATE/.test(String(c[0])))).toBe(false);
    // B6: the success audit carries the tenant.
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PAYMENT_SUCCEEDED', tenantId: 100 }),
    );
  });

  it('an invoice failure rolls back the whole fulfilment (no paid-without-plan)', async () => {
    h.dbQuery.mockResolvedValue([
      { id: 9, tx_ref: 'TX', tenant_id: 100, simulated: 1, status: 'PENDING', plan_id: 2 },
    ]);
    h.txQuery.mockImplementation(async (sql: string) => {
      if (/INSERT INTO invoices/.test(sql)) throw new Error('disk full');
      if (/UPDATE payments SET status = 'SUCCESS'/.test(sql)) return { affectedRows: 1 };
      if (/SELECT status FROM tenants/.test(sql)) return [{ status: 'ACTIVE' }];
      return [];
    });
    await expect(
      new PaymentsService(db, logger, audit).confirmSimulated(TENANT, 'TX', 'success'),
    ).rejects.toThrow('disk full');
    expect(h.tx.rolledBack).toBe(1);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('a FAILED payment can never be confirmed as paid', async () => {
    h.dbQuery.mockResolvedValue([
      { id: 9, tx_ref: 'TX', tenant_id: 100, simulated: 1, status: 'FAILED' },
    ]);
    await expect(
      new PaymentsService(db, logger, audit).confirmSimulated(TENANT, 'TX', 'success'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.txQuery).not.toHaveBeenCalled();
  });

  it('confirming an already-paid payment is an idempotent no-op', async () => {
    h.dbQuery.mockResolvedValue([
      { id: 9, tx_ref: 'TX', tenant_id: 100, simulated: 1, status: 'SUCCESS' },
    ]);
    await expect(
      new PaymentsService(db, logger, audit).confirmSimulated(TENANT, 'TX', 'success'),
    ).resolves.toEqual({ txRef: 'TX', status: 'SUCCESS' });
    expect(h.txQuery).not.toHaveBeenCalled();
  });

  it('PAYMENT_INITIATED is audited against the tenant', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM plans WHERE id/.test(sql)) return [PUBLIC_PLAN];
      if (/FROM tenants WHERE id/.test(sql)) return [{ name: 'Acme', status: 'ACTIVE' }];
      return { insertId: 1 };
    });
    await new PaymentsService(db, logger, audit).initiate(TENANT, { planId: 2, provider: 'MOCK' });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PAYMENT_INITIATED', tenantId: 100 }),
    );
  });

  it('redeem consumes the code, verifies and applies the plan atomically', async () => {
    h.dbQuery.mockResolvedValue([
      { id: 5, tenant_id: 100, code_prefix: 'ABCD', plan_id: 2, billing_cycle: 'MONTHLY' },
    ]);
    fulfilTx();
    const out = await new ActivationCodesService(db, audit, mailer).redeem(TENANT, 'ABCD-1234');
    expect(out).toMatchObject({ ok: true, planCode: 'PRO' });
    expect(h.tx.committed).toBe(1);
    const sqls = h.txQuery.mock.calls.map((c) => String(c[0]));
    expect(sqls.findIndex((s) => /SELECT status FROM tenants/.test(s))).toBeLessThan(
      sqls.findIndex((s) => /SET status = 'REDEEMED'/.test(s)),
    );
    expect(sqls.some((s) => /INSERT INTO subscriptions/.test(s))).toBe(true);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ACTIVATION_CODE_REDEEMED', tenantId: 100 }),
    );
  });

  it('a code used concurrently is reported as used (audited, nothing granted)', async () => {
    h.dbQuery.mockResolvedValue([{ id: 5, tenant_id: 100, code_prefix: 'ABCD', plan_id: 2 }]);
    h.txQuery.mockImplementation(async (sql: string) =>
      /SELECT status FROM tenants/.test(sql) ? [{ status: 'ACTIVE' }] : { affectedRows: 0 },
    );
    await expect(
      new ActivationCodesService(db, audit, mailer).redeem(TENANT, 'ABCD-1234'),
    ).rejects.toThrow('just used');
    expect(h.txQuery.mock.calls.some((c) => /INSERT INTO subscriptions/.test(c[0]))).toBe(false);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ACTIVATION_CODE_FAILED', tenantId: 100 }),
    );
  });
});
