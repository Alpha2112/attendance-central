/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';

/**
 * Tenant/workspace isolation for Billing (Phase 5).
 *  - a tenant may only read/confirm its OWN payments (cross-tenant → 404);
 *  - a platform admin confined to a workspace host is confined to that workspace
 *    (payment ownership + which tenant me/initiate/history/entitlements target),
 *    never bypassed — only an unconfined platform admin sees across tenants.
 */

const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  audit: vi.fn(),
  resolve: vi.fn(),
  usage: vi.fn(),
}));

vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));

const { PaymentsService } = await import('../modules/payments/payments.service.js');
const { SubscriptionsService } = await import('../modules/plans/subscriptions.service.js');

const db = { query: h.dbQuery } as any;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
const audit = { record: h.audit } as any;
const entitlements = { resolve: h.resolve, usage: h.usage } as any;

const base = {
  email: 'a@b.c',
  fullName: 'A',
  status: 'ACTIVE',
  roles: [],
  permissions: [],
  organizationId: 1,
};
const TENANT = { ...base, id: 2, tenantId: 100, scope: 'TENANT' as const };
const PLATFORM = { ...base, id: 1, tenantId: 3, scope: 'PLATFORM' as const };
const PLATFORM_IN_WS = { ...PLATFORM, workspaceTenantId: 11 } as any;

beforeEach(() => vi.clearAllMocks());

describe('PaymentsService.status — ownership', () => {
  it('a tenant cannot read another tenant’s payment (404)', async () => {
    h.dbQuery.mockResolvedValue([{ tx_ref: 'TX', tenant_id: 999, status: 'PENDING', amount: 1 }]);
    const svc = new PaymentsService(db, logger, audit);
    await expect(svc.status(TENANT as any, 'TX')).rejects.toThrow(NotFoundException);
  });

  it('a confined platform admin cannot read a payment outside its workspace (404)', async () => {
    h.dbQuery.mockResolvedValue([{ tx_ref: 'TX', tenant_id: 999, status: 'PENDING', amount: 1 }]);
    const svc = new PaymentsService(db, logger, audit);
    await expect(svc.status(PLATFORM_IN_WS, 'TX')).rejects.toThrow(NotFoundException);
  });

  it('a confined platform admin can read a payment in its workspace', async () => {
    h.dbQuery.mockResolvedValue([{ tx_ref: 'TX', tenant_id: 11, status: 'PENDING', amount: 1 }]);
    const svc = new PaymentsService(db, logger, audit);
    await expect(svc.status(PLATFORM_IN_WS, 'TX')).resolves.toMatchObject({ txRef: 'TX' });
  });

  it('an unconfined platform admin can read any payment', async () => {
    h.dbQuery.mockResolvedValue([{ tx_ref: 'TX', tenant_id: 999, status: 'PENDING', amount: 1 }]);
    const svc = new PaymentsService(db, logger, audit);
    await expect(svc.status(PLATFORM as any, 'TX')).resolves.toMatchObject({ txRef: 'TX' });
  });
});

describe('PaymentsService.confirmSimulated — ownership', () => {
  it('a tenant cannot confirm another tenant’s payment (404)', async () => {
    h.dbQuery.mockResolvedValue([{ id: 9, tenant_id: 999, simulated: 1, status: 'PENDING' }]);
    const svc = new PaymentsService(db, logger, audit);
    await expect(svc.confirmSimulated(TENANT as any, 'TX', 'success')).rejects.toThrow(
      NotFoundException,
    );
  });
});

describe('PaymentsService — me/initiate target the active tenant', () => {
  it('myHistory reads the workspace tenant for a confined platform admin', async () => {
    h.dbQuery.mockResolvedValue([]);
    const svc = new PaymentsService(db, logger, audit);
    await svc.myHistory(PLATFORM_IN_WS);
    // Both the payments and invoices history queries bind the workspace tenant (11).
    for (const call of h.dbQuery.mock.calls) {
      expect(call[1]).toEqual([11]);
    }
  });

  it('initiate stamps the workspace tenant on the new payment', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM plans WHERE id/i.test(sql))
        return [
          {
            id: 1,
            price_monthly: 100,
            price_annual: 1000,
            currency: 'ETB',
            code: 'PRO',
            is_public: 1,
            status: 'ACTIVE',
          },
        ];
      if (/FROM tenants WHERE id/i.test(sql)) return [{ name: 'Workspace' }];
      if (/INSERT INTO payments/i.test(sql)) return { insertId: 1 };
      return [];
    });
    const svc = new PaymentsService(db, logger, audit);
    await svc.initiate(PLATFORM_IN_WS, { planId: 1, provider: 'MOCK' });
    const insert = h.dbQuery.mock.calls.find((c) => /INSERT INTO payments/i.test(c[0]))!;
    expect(insert[1][0]).toBe(11); // tenant_id = workspace, not home tenant 3
  });

  it('builds the simulated checkout on the caller origin (Issue A: keeps the session)', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM plans WHERE id/i.test(sql))
        return [
          {
            id: 1,
            price_monthly: 100,
            price_annual: 1000,
            currency: 'ETB',
            code: 'PRO',
            is_public: 1,
            status: 'ACTIVE',
          },
        ];
      if (/FROM tenants WHERE id/i.test(sql)) return [{ name: 'Acme' }];
      if (/INSERT INTO payments/i.test(sql)) return { insertId: 1 };
      return [];
    });
    const svc = new PaymentsService(db, logger, audit);
    const out = await svc.initiate(
      TENANT as any,
      { planId: 1, provider: 'MOCK' },
      'http://acme.lvh.me:3001',
    );
    // Checkout stays on the user's workspace origin, not a hardcoded localhost.
    expect(String(out.checkoutUrl)).toMatch(
      /^http:\/\/acme\.lvh\.me:3001\/payment\/checkout\?txRef=/,
    );
  });

  it('falls back to APP_BASE_URL when no origin is forwarded', async () => {
    h.dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM plans WHERE id/i.test(sql))
        return [
          {
            id: 1,
            price_monthly: 100,
            price_annual: 1000,
            currency: 'ETB',
            code: 'PRO',
            is_public: 1,
            status: 'ACTIVE',
          },
        ];
      if (/FROM tenants WHERE id/i.test(sql)) return [{ name: 'Acme' }];
      if (/INSERT INTO payments/i.test(sql)) return { insertId: 1 };
      return [];
    });
    const svc = new PaymentsService(db, logger, audit);
    const out = await svc.initiate(TENANT as any, { planId: 1, provider: 'MOCK' });
    expect(String(out.checkoutUrl)).toMatch(/\/payment\/checkout\?txRef=/);
  });
});

describe('SubscriptionsService.myEntitlements — active tenant', () => {
  it('resolves the workspace tenant for a confined platform admin', async () => {
    h.resolve.mockResolvedValue({
      maxUsers: null,
      maxDevices: null,
      deviceModelLimit: null,
      hasSubscription: false,
      active: true,
    });
    h.usage.mockResolvedValue({ users: 0, devices: 0, deviceModels: 0 });
    const svc = new SubscriptionsService(db, audit, entitlements);
    await svc.myEntitlements(PLATFORM_IN_WS);
    expect(h.resolve).toHaveBeenCalledWith(11); // workspace 11, not home 3
    expect(h.usage).toHaveBeenCalledWith(11);
  });

  it('resolves its own tenant for a true tenant', async () => {
    h.resolve.mockResolvedValue({
      maxUsers: null,
      maxDevices: null,
      deviceModelLimit: null,
      hasSubscription: false,
      active: true,
    });
    h.usage.mockResolvedValue({ users: 0, devices: 0, deviceModels: 0 });
    const svc = new SubscriptionsService(db, audit, entitlements);
    await svc.myEntitlements(TENANT as any);
    expect(h.resolve).toHaveBeenCalledWith(100);
  });
});
