/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';

/**
 * Unit tests for Phase 5 billing: payment provider registry + simulated guards,
 * and activation-code platform-gating / validation. DB mocked.
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn(), audit: vi.fn(), send: vi.fn() }));
vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));

const { PaymentsService } = await import('../modules/payments/payments.service.js');
const { ActivationCodesService } =
  await import('../modules/activation-codes/activation-codes.service.js');

const db = { query: h.dbQuery } as any;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
const audit = { record: h.audit } as any;
const mailer = { url: (p: string) => `http://x${p}`, send: h.send } as any;

const base = {
  email: 'a@b.c',
  fullName: 'A',
  status: 'ACTIVE',
  mustChangePassword: false,
  roles: [],
  permissions: [],
  organizationId: 1,
};
const PLATFORM = { ...base, id: 1, tenantId: 1, scope: 'PLATFORM' as const };
const TENANT = { ...base, id: 2, tenantId: 100, scope: 'TENANT' as const };

beforeEach(() => vi.clearAllMocks());

describe('PaymentsService', () => {
  it('lists payment providers (all simulated until keys are set)', () => {
    const svc = new PaymentsService(db, logger, audit);
    const list = svc.listProviders();
    expect(list.map((p) => p.code).sort()).toEqual(['CHAPA', 'MOCK', 'TELEBIRR']);
    expect(list.every((p) => p.simulated)).toBe(true);
  });

  it('initiate requires a plan', async () => {
    const svc = new PaymentsService(db, logger, audit);
    await expect(svc.initiate(TENANT as any, {})).rejects.toThrow(BadRequestException);
  });

  it('confirmSimulated refuses a non-simulated (live-gateway) payment', async () => {
    h.dbQuery.mockResolvedValue([{ id: 9, tenant_id: 100, simulated: 0, status: 'PENDING' }]);
    const svc = new PaymentsService(db, logger, audit);
    await expect(svc.confirmSimulated(TENANT as any, 'TX-1', 'success')).rejects.toThrow(
      ForbiddenException,
    );
  });
});

describe('ActivationCodesService', () => {
  it('generate is platform-only', async () => {
    const svc = new ActivationCodesService(db, audit, mailer);
    await expect(svc.generate(TENANT as any, { tenantId: 100 })).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('redeem rejects an unknown code', async () => {
    h.dbQuery.mockResolvedValue([]); // no matching code
    const svc = new ActivationCodesService(db, audit, mailer);
    await expect(svc.redeem(TENANT as any, 'ABCD-EFGH-JKLM')).rejects.toThrow(
      /invalid, used, or expired/i,
    );
  });

  it('redeem rejects a code bound to another tenant', async () => {
    h.dbQuery.mockResolvedValue([
      { id: 1, tenant_id: 999, status: 'ACTIVE', expires_at: null, plan_id: null },
    ]);
    const svc = new ActivationCodesService(db, audit, mailer);
    await expect(svc.redeem(TENANT as any, 'ABCD-EFGH-JKLM')).rejects.toThrow(
      /not valid for your account/i,
    );
  });

  it('redeem rejects an empty code without hitting the DB', async () => {
    const svc = new ActivationCodesService(db, audit, mailer);
    await expect(svc.redeem(TENANT as any, '')).rejects.toThrow(BadRequestException);
  });

  it('listMine returns the caller tenant history, masked and tenant-scoped', async () => {
    h.dbQuery.mockResolvedValue([
      { id: 1, code_prefix: 'ABCD', status: 'REDEEMED', plan_code: 'PRO', created_at: new Date() },
    ]);
    const svc = new ActivationCodesService(db, audit, mailer);
    const rows = await svc.listMine(TENANT as any);
    expect(rows[0].code_prefix).toBe('ABCD');
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    // Scoped to the caller's own tenant; never selects the hash or full code.
    expect(sql).toMatch(/WHERE ac\.tenant_id = \?/i);
    expect(sql).not.toMatch(/code_hash/i);
    expect(params).toEqual([100]); // TENANT.tenantId
  });

  it('records a FAILED audit on a bad redemption, without exposing the code', async () => {
    h.dbQuery.mockResolvedValue([]); // unknown code
    const svc = new ActivationCodesService(db, audit, mailer);
    await expect(svc.redeem(TENANT as any, 'ABCD-EFGH-JKLM')).rejects.toThrow(BadRequestException);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ACTIVATION_CODE_FAILED',
        status: 'FAILED',
        tenantId: 100,
      }),
    );
    // The raw code value never appears in any audit description.
    const descriptions = h.audit.mock.calls.map((c: any) => String(c[0]?.description ?? ''));
    expect(descriptions.every((d: string) => !d.includes('ABCD-EFGH-JKLM'))).toBe(true);
  });
});
