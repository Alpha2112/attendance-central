/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException, BadRequestException } from '@nestjs/common';

/**
 * Service-level tenant isolation for Integrations & Outbox (SaaS Phase 1):
 *  - list / stats are confined to the caller's tenant (and its outbox + delivery
 *    rows, which are scoped through their parent organization / integration);
 *  - a cross-tenant detail / update / delete / test is a 404 (never reveals the
 *    row's existence, never mutates it);
 *  - a platform admin confined to a workspace host creates integrations in that
 *    workspace's org + tenant, not the legacy default org;
 *  - an unconfined platform admin sees the whole platform.
 *
 * The DatabaseClient is mocked, so the concern is purely the scoping behaviour.
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn() }));

vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));
vi.mock('@attendance/integration', () => ({
  WebhookSigner: class {
    hmacSecret = () => 'secret';
    sign = () => ({ header: 'sig' });
  },
}));

const { IntegrationsService } = await import('../modules/integrations/integrations.service.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const db = { query: h.dbQuery } as any;
const audit = { record: vi.fn() } as any;
// Plan checks always pass here — subscription enforcement has its own spec.
const entitlements = { featureViolation: vi.fn(async () => null) } as any;
const makeSvc = () => new IntegrationsService(db, logger, audit, entitlements);

const TENANT_A = { userId: 1, organizationId: 10, tenantId: 100, scope: 'TENANT' as const };
const PLATFORM = { userId: 9, organizationId: 1, tenantId: 3, scope: 'PLATFORM' as const };
// A platform admin acting inside tenant 11's workspace host (guard points
// organizationId at that workspace's home org, here 20).
const PLATFORM_IN_WS = {
  userId: 9,
  organizationId: 20,
  tenantId: 3,
  scope: 'PLATFORM' as const,
  workspaceTenantId: 11,
};

beforeEach(() => vi.clearAllMocks());

describe('IntegrationsService — list/stats scoping', () => {
  it('list scopes to the caller tenant', async () => {
    h.dbQuery.mockResolvedValue([]);
    await makeSvc().list(TENANT_A);
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(sql).toMatch(/i\.tenant_id = \?/i);
    expect(params).toEqual([100]);
  });

  it('list is unscoped for an unconfined platform admin', async () => {
    h.dbQuery.mockResolvedValue([]);
    await makeSvc().list(PLATFORM);
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(sql).not.toMatch(/tenant_id/i);
    expect(params).toEqual([]);
  });

  it('stats scopes backlog + deliveries + endpoints through each parent', async () => {
    h.dbQuery.mockResolvedValue([{ n: 0, total: 0, success: 0, avg_latency: 0 }]);
    await makeSvc().stats(TENANT_A);
    const [backlog, delivery, endpoints] = h.dbQuery.mock.calls;
    // backlog: outbox_events has no tenant_id → scope via its organization.
    expect(backlog![0]).toMatch(/outbox_events/i);
    expect(backlog![0]).toMatch(/organizations WHERE tenant_id = \?/i);
    expect(backlog![1]).toEqual([100]);
    // deliveries: delivery_attempts only has integration_id → scope via it.
    expect(delivery![0]).toMatch(/delivery_attempts/i);
    expect(delivery![0]).toMatch(/integrations WHERE tenant_id = \?/i);
    expect(delivery![1]).toEqual([100]);
    // active endpoints: integrations.tenant_id directly.
    expect(endpoints![0]).toMatch(/tenant_id = \?/i);
    expect(endpoints![1]).toEqual([100]);
  });

  it('stats is unscoped for an unconfined platform admin', async () => {
    h.dbQuery.mockResolvedValue([{ n: 0, total: 0, success: 0, avg_latency: 0 }]);
    await makeSvc().stats(PLATFORM);
    const [backlog, delivery, endpoints] = h.dbQuery.mock.calls;
    expect(backlog![0]).not.toMatch(/WHERE tenant_id|organizations WHERE/i);
    expect(backlog![1]).toEqual([]);
    expect(delivery![0]).not.toMatch(/integrations WHERE tenant_id/i);
    expect(delivery![1]).toEqual([]);
    expect(endpoints![1]).toEqual([]);
  });
});

describe('IntegrationsService — cross-tenant read/write is 404', () => {
  it('getDetail of a foreign (or missing) integration throws 404 via scoped getRow', async () => {
    h.dbQuery.mockResolvedValue([]); // scoped SELECT finds nothing for this tenant
    await expect(makeSvc().getDetail(7, TENANT_A)).rejects.toThrow(NotFoundException);
    const [sql, params] = h.dbQuery.mock.calls[0]!;
    expect(sql).toMatch(/WHERE id = \?.*tenant_id = \?/is);
    expect(params).toEqual([7, 100]);
  });

  it('update of a foreign integration throws 404 and never issues an UPDATE', async () => {
    h.dbQuery.mockResolvedValue([]); // getRow finds nothing
    await expect(makeSvc().update(7, { name: 'x' } as any, TENANT_A)).rejects.toThrow(
      NotFoundException,
    );
    expect(h.dbQuery.mock.calls.every((c) => !/UPDATE integrations/i.test(c[0]))).toBe(true);
  });

  it('remove of a foreign integration throws 404 and never issues a DELETE', async () => {
    h.dbQuery.mockResolvedValue([]); // getRow finds nothing
    await expect(makeSvc().remove(7, TENANT_A)).rejects.toThrow(NotFoundException);
    expect(h.dbQuery.mock.calls.every((c) => !/DELETE FROM integrations/i.test(c[0]))).toBe(true);
  });

  it('testDispatch of a foreign integration throws 404 (no signing key leak)', async () => {
    h.dbQuery.mockResolvedValue([]); // getRow finds nothing
    await expect(makeSvc().testDispatch(7, TENANT_A)).rejects.toThrow(NotFoundException);
  });

  it('remove of an OWNED integration proceeds to DELETE', async () => {
    h.dbQuery
      .mockResolvedValueOnce([{ id: 7, tenant_id: 100 }]) // getRow: owned
      .mockResolvedValue({}); // DELETE
    const res = await makeSvc().remove(7, TENANT_A);
    expect(res).toEqual({ success: true });
    expect(
      h.dbQuery.mock.calls.some((c) => /DELETE FROM integrations WHERE id = \?/i.test(c[0])),
    ).toBe(true);
  });
});

describe('IntegrationsService — create stamps the active workspace', () => {
  function findInsert() {
    return h.dbQuery.mock.calls.find((c) => /INSERT INTO integrations/i.test(c[0]));
  }

  it('a platform admin confined to a workspace writes that workspace org + tenant', async () => {
    h.dbQuery.mockResolvedValue({ insertId: 99 });
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 99 });
    await svc.create({ name: 'W', endpointUrl: 'https://x' } as any, PLATFORM_IN_WS);
    const insert = findInsert()!;
    expect(insert[1][0]).toBe(20); // organization_id = workspace org (not legacy ORG_ID=1)
    expect(insert[1][1]).toBe(11); // tenant_id = workspaceTenantId
  });

  it('a true tenant writes its own org + tenant', async () => {
    h.dbQuery.mockResolvedValue({ insertId: 99 });
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 99 });
    await svc.create({ name: 'W', endpointUrl: 'https://x' } as any, TENANT_A);
    const insert = findInsert()!;
    expect(insert[1][0]).toBe(10); // organization_id = tenant's org
    expect(insert[1][1]).toBe(100); // tenant_id = tenant's tenant
  });

  it('an unconfined platform admin falls back to the legacy default org', async () => {
    h.dbQuery.mockResolvedValue({ insertId: 99 });
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 99 });
    await svc.create({ name: 'W', endpointUrl: 'https://x' } as any, PLATFORM);
    const insert = findInsert()!;
    expect(insert[1][0]).toBe(1); // organization_id = ORG_ID
  });
});

describe('IntegrationsService — guided setup lifecycle (advanceSetup)', () => {
  const noUpdate = () =>
    h.dbQuery.mock.calls.every((c) => !/UPDATE integrations/i.test(c[0] as string));

  it('rejects an unknown state before touching the DB', async () => {
    await expect(makeSvc().advanceSetup(7, 'NOPE', TENANT_A)).rejects.toThrow(BadRequestException);
    expect(h.dbQuery).not.toHaveBeenCalled();
  });

  it('a foreign/missing integration is 404 and issues no UPDATE', async () => {
    h.dbQuery.mockResolvedValue([]); // getRow finds nothing for this tenant
    await expect(makeSvc().advanceSetup(7, 'ACTIVE', TENANT_A)).rejects.toThrow(NotFoundException);
    expect(noUpdate()).toBe(true);
  });

  it('advances forward and flips status to ACTIVE when reaching ACTIVE', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'VERIFYING' }]); // getRow
    h.dbQuery.mockResolvedValueOnce([{ ok: 1 }]); // verification: a SUCCESS attempt exists
    h.dbQuery.mockResolvedValue({}); // UPDATE
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7, setupStatus: 'ACTIVE' });
    await svc.advanceSetup(7, 'active', TENANT_A);
    const upd = h.dbQuery.mock.calls.find((c) =>
      /UPDATE integrations SET setup_status/i.test(c[0]),
    );
    expect(upd).toBeTruthy();
    expect(upd![0]).toMatch(/status = 'ACTIVE'/);
    expect(upd![1]).toEqual(['ACTIVE', 7]);
  });

  it('allows the wizard Back step before activation without touching delivery status', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'VERIFYING' }]); // getRow
    h.dbQuery.mockResolvedValue({}); // UPDATE
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7 });
    await svc.advanceSetup(7, 'AWAITING_ENDPOINT_CONFIGURATION', TENANT_A);
    const upd = h.dbQuery.mock.calls.find((c) =>
      /UPDATE integrations SET setup_status/i.test(c[0]),
    );
    expect(upd![1]).toEqual(['AWAITING_ENDPOINT_CONFIGURATION', 7]);
    expect(upd![0]).not.toMatch(/\bstatus = '/); // only setup_status, never `status`
  });

  it('allows Back from endpoint configuration to receiver registration', async () => {
    h.dbQuery.mockResolvedValueOnce([
      { id: 7, tenant_id: 100, setup_status: 'AWAITING_ENDPOINT_CONFIGURATION' },
    ]);
    h.dbQuery.mockResolvedValue({});
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7 });
    await expect(
      svc.advanceSetup(7, 'AWAITING_RECEIVER_REGISTRATION', TENANT_A),
    ).resolves.toBeTruthy();
  });

  it('rejects rewinding a live (ACTIVE) integration back into setup', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'ACTIVE' }]); // getRow
    await expect(makeSvc().advanceSetup(7, 'CONFIGURED', TENANT_A)).rejects.toThrow(
      BadRequestException,
    );
    expect(noUpdate()).toBe(true);
  });

  it('is idempotent — re-asserting the current state issues no UPDATE', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'ACTIVE' }]); // getRow
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7, setupStatus: 'ACTIVE' });
    await svc.advanceSetup(7, 'ACTIVE', TENANT_A);
    expect(noUpdate()).toBe(true);
  });

  it('records an audit entry on a successful advance', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'VERIFYING' }]); // getRow
    h.dbQuery.mockResolvedValueOnce([{ ok: 1 }]); // verification: a SUCCESS attempt exists
    h.dbQuery.mockResolvedValue({}); // UPDATE
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7 });
    await svc.advanceSetup(7, 'ACTIVE', TENANT_A);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'INTEGRATION_SETUP_ADVANCED', resourceId: '7' }),
    );
  });
});

describe('IntegrationsService — activation requires a successful verification', () => {
  const noUpdate = () =>
    h.dbQuery.mock.calls.every((c) => !/UPDATE integrations/i.test(c[0] as string));
  const verifySql = () =>
    h.dbQuery.mock.calls.find((c) => /FROM delivery_attempts/i.test(c[0] as string));

  it('rejects VERIFYING → ACTIVE when no test delivery succeeded since the last setup change', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'VERIFYING' }]); // getRow
    h.dbQuery.mockResolvedValueOnce([]); // no SUCCESS attempt
    await expect(makeSvc().advanceSetup(7, 'ACTIVE', TENANT_A)).rejects.toThrow(
      /Run verification first/,
    );
    expect(noUpdate()).toBe(true);
    expect(verifySql()![0]).toMatch(/setup_updated_at/); // must be AFTER the last change
    expect(verifySql()![1]).toEqual([7]);
  });

  it('rejects skipping straight from an early setup step to ACTIVE', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'DRAFT' }]);
    h.dbQuery.mockResolvedValueOnce([]);
    await expect(makeSvc().advanceSetup(7, 'ACTIVE', TENANT_A)).rejects.toThrow(
      BadRequestException,
    );
    expect(noUpdate()).toBe(true);
  });

  it('fails closed when the verification lookup returns something unexpected', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'VERIFYING' }]);
    h.dbQuery.mockResolvedValueOnce({}); // not a row array
    await expect(makeSvc().advanceSetup(7, 'ACTIVE', TENANT_A)).rejects.toThrow(
      BadRequestException,
    );
    expect(noUpdate()).toBe(true);
  });

  it('re-enabling DISABLED → ACTIVE requires a past successful delivery (any time)', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'DISABLED' }]);
    h.dbQuery.mockResolvedValueOnce([]);
    await expect(makeSvc().advanceSetup(7, 'ACTIVE', TENANT_A)).rejects.toThrow(/Test connection/);
    expect(verifySql()![0]).not.toMatch(/setup_updated_at/);
    // Only attempts signed with the CURRENT key count (rotate → disable → re-enable).
    expect(verifySql()![0]).toMatch(/signing_key_rotated_at/);
    expect(verifySql()![0]).toMatch(/delivery_config_changed_at/);
    expect(noUpdate()).toBe(true);
  });

  it('re-enables a previously verified DISABLED integration', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'DISABLED' }]);
    h.dbQuery.mockResolvedValueOnce([{ ok: 1 }]);
    h.dbQuery.mockResolvedValue({});
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7 });
    await svc.advanceSetup(7, 'ACTIVE', TENANT_A);
    expect(noUpdate()).toBe(false);
  });

  it('rotateKey stamps signing_key_rotated_at so older successes stop counting', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'ACTIVE' }]); // getRow
    h.dbQuery.mockResolvedValue({});
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7 });
    await svc.rotateKey(7, TENANT_A);
    const upd = h.dbQuery.mock.calls.find((c) => /SET signing_key_ref/i.test(c[0] as string));
    expect(upd![0]).toMatch(/signing_key_rotated_at = NOW\(6\)/);
  });

  it('halting (DISABLED) never needs a verification lookup', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100, setup_status: 'ACTIVE' }]);
    h.dbQuery.mockResolvedValue({});
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7 });
    await svc.advanceSetup(7, 'DISABLED', TENANT_A);
    expect(verifySql()).toBeUndefined();
  });
});

describe('IntegrationsService — update() cannot bypass activation verification', () => {
  const updateCall = () =>
    h.dbQuery.mock.calls.find((c) => /^UPDATE integrations SET/i.test(String(c[0]).trim()));
  const verifyCall = () =>
    h.dbQuery.mock.calls.find((c) => /FROM delivery_attempts/i.test(c[0] as string));
  const DISABLED_ROW = {
    id: 7,
    tenant_id: 100,
    status: 'DISABLED',
    endpoint_url: 'https://hr.example/hook',
    auth_type: 'ED25519',
  };
  const svcWithDetail = () => {
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7 });
    return svc;
  };

  it('PATCH status ACTIVE on a non-live integration without a verified delivery is rejected', async () => {
    h.dbQuery.mockResolvedValueOnce([DISABLED_ROW]); // getRow
    h.dbQuery.mockResolvedValueOnce([]); // no qualifying SUCCESS
    await expect(svcWithDetail().update(7, { status: 'ACTIVE' } as any, TENANT_A)).rejects.toThrow(
      /Test connection/,
    );
    expect(updateCall()).toBeUndefined();
    expect(verifyCall()![0]).toMatch(/delivery_config_changed_at/);
  });

  it('PATCH status ACTIVE is allowed once a delivery succeeded after the last change', async () => {
    h.dbQuery.mockResolvedValueOnce([DISABLED_ROW]);
    h.dbQuery.mockResolvedValueOnce([{ ok: 1 }]);
    h.dbQuery.mockResolvedValue({});
    await svcWithDetail().update(7, { status: 'ACTIVE' } as any, TENANT_A);
    expect(updateCall()![1]).toEqual(['ACTIVE', 7]);
  });

  it('activating in the same request as an endpoint change is rejected before any lookup', async () => {
    h.dbQuery.mockResolvedValueOnce([DISABLED_ROW]);
    await expect(
      svcWithDetail().update(
        7,
        { status: 'ACTIVE', endpointUrl: 'https://other.example/x' } as any,
        TENANT_A,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(verifyCall()).toBeUndefined();
    expect(updateCall()).toBeUndefined();
  });

  it('re-asserting ACTIVE on a live integration needs no verification', async () => {
    h.dbQuery.mockResolvedValueOnce([{ ...DISABLED_ROW, status: 'ACTIVE' }]);
    h.dbQuery.mockResolvedValue({});
    await svcWithDetail().update(7, { status: 'ACTIVE', name: 'x' } as any, TENANT_A);
    expect(verifyCall()).toBeUndefined();
  });

  it('changing the endpoint of a live integration stamps delivery_config_changed_at and keeps delivering', async () => {
    h.dbQuery.mockResolvedValueOnce([{ ...DISABLED_ROW, status: 'ACTIVE' }]);
    h.dbQuery.mockResolvedValue({});
    const svc = svcWithDetail();
    vi.spyOn(svc as any, 'runTestDelivery').mockResolvedValue({ success: true });
    await svc.update(7, { endpointUrl: 'https://hr.example/v2' } as any, TENANT_A);
    const upd = updateCall()!;
    expect(upd[0]).toMatch(/delivery_config_changed_at = NOW\(6\)/);
    expect(upd[0]).not.toMatch(/\bstatus = /);
    expect(upd[1]).toEqual(['https://hr.example/v2', 7]);
  });

  it('changing the signing mode stamps it too; an unchanged endpoint does not', async () => {
    h.dbQuery.mockResolvedValueOnce([DISABLED_ROW]);
    h.dbQuery.mockResolvedValue({});
    await svcWithDetail().update(7, { authType: 'HMAC_SHA256' } as any, TENANT_A);
    expect(updateCall()![0]).toMatch(/delivery_config_changed_at/);

    vi.clearAllMocks();
    h.dbQuery.mockResolvedValueOnce([DISABLED_ROW]);
    h.dbQuery.mockResolvedValue({});
    await svcWithDetail().update(7, { endpointUrl: 'https://hr.example/hook' } as any, TENANT_A);
    expect(updateCall()![0]).not.toMatch(/delivery_config_changed_at/);
  });
});

describe('IntegrationsService — nothing goes live unverified (create + live endpoint edits)', () => {
  const updateCall = () =>
    h.dbQuery.mock.calls.find((c) => /^UPDATE integrations SET/i.test(String(c[0]).trim()));
  const LIVE_ROW = {
    id: 7,
    tenant_id: 100,
    status: 'ACTIVE',
    endpoint_url: 'https://hr.example/hook',
    auth_type: 'ED25519',
  };
  const svcWithProbe = (success: boolean, extra: Record<string, unknown> = {}) => {
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7 });
    const probe = vi
      .spyOn(svc as any, 'runTestDelivery')
      .mockResolvedValue({ success, httpStatus: success ? 200 : 401, ...extra });
    return { svc, probe };
  };

  it('create defaults to PENDING (not delivered to) instead of ACTIVE', async () => {
    h.dbQuery.mockResolvedValue({ insertId: 99 });
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 99 });
    await svc.create({ name: 'W', endpointUrl: 'https://x' } as any, TENANT_A);
    const insert = h.dbQuery.mock.calls.find((c) => /INSERT INTO integrations/i.test(c[0]))!;
    expect(insert[1]).toContain('PENDING');
    expect(insert[1]).not.toContain('ACTIVE');
  });

  it('create with status ACTIVE is rejected before any write', async () => {
    await expect(
      makeSvc().create({ name: 'W', endpointUrl: 'https://x', status: 'ACTIVE' } as any, TENANT_A),
    ).rejects.toThrow(BadRequestException);
    expect(h.dbQuery).not.toHaveBeenCalled();
  });

  it('a live endpoint change is probed with the NEW target and saved only on success', async () => {
    h.dbQuery.mockResolvedValueOnce([LIVE_ROW]); // getRow
    h.dbQuery.mockResolvedValue({});
    const { svc, probe } = svcWithProbe(true);
    await svc.update(7, { endpointUrl: 'https://hr.example/v2' } as any, TENANT_A);
    expect(probe).toHaveBeenCalledWith(LIVE_ROW, {
      endpointUrl: 'https://hr.example/v2',
      authType: 'ED25519',
    });
    expect(updateCall()![0]).toMatch(/delivery_config_changed_at = NOW\(6\)/);
  });

  it('a failed probe rejects the edit and changes nothing (old endpoint keeps delivering)', async () => {
    h.dbQuery.mockResolvedValueOnce([LIVE_ROW]);
    h.dbQuery.mockResolvedValue({});
    const { svc } = svcWithProbe(false);
    await expect(
      svc.update(7, { endpointUrl: 'https://wrong.example/x' } as any, TENANT_A),
    ).rejects.toThrow(/HTTP 401.*Nothing was changed/);
    expect(updateCall()).toBeUndefined();
  });

  it('a live signing-mode change is probed with the new mode', async () => {
    h.dbQuery.mockResolvedValueOnce([LIVE_ROW]);
    h.dbQuery.mockResolvedValue({});
    const { svc, probe } = svcWithProbe(true);
    await svc.update(7, { authType: 'HMAC_SHA256' } as any, TENANT_A);
    expect(probe).toHaveBeenCalledWith(LIVE_ROW, {
      endpointUrl: 'https://hr.example/hook',
      authType: 'HMAC_SHA256',
    });
  });

  it('no probe when the integration is not live, or is being stopped in the same edit', async () => {
    h.dbQuery.mockResolvedValueOnce([{ ...LIVE_ROW, status: 'DISABLED' }]);
    h.dbQuery.mockResolvedValue({});
    const a = svcWithProbe(false);
    await a.svc.update(7, { endpointUrl: 'https://hr.example/v2' } as any, TENANT_A);
    expect(a.probe).not.toHaveBeenCalled();

    vi.clearAllMocks();
    h.dbQuery.mockResolvedValueOnce([LIVE_ROW]);
    h.dbQuery.mockResolvedValue({});
    const b = svcWithProbe(false);
    await b.svc.update(
      7,
      { endpointUrl: 'https://hr.example/v2', status: 'DISABLED' } as any,
      TENANT_A,
    );
    expect(b.probe).not.toHaveBeenCalled();
  });

  it('no probe when the endpoint is unchanged', async () => {
    h.dbQuery.mockResolvedValueOnce([LIVE_ROW]);
    h.dbQuery.mockResolvedValue({});
    const { svc, probe } = svcWithProbe(false);
    await svc.update(7, { endpointUrl: 'https://hr.example/hook', name: 'n' } as any, TENANT_A);
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('IntegrationsService — rotateKey', () => {
  it('a foreign integration is 404 and issues no UPDATE', async () => {
    h.dbQuery.mockResolvedValue([]); // getRow finds nothing
    await expect(makeSvc().rotateKey(7, TENANT_A)).rejects.toThrow(NotFoundException);
    expect(h.dbQuery.mock.calls.every((c) => !/UPDATE integrations/i.test(c[0] as string))).toBe(
      true,
    );
  });

  it('assigns a new signing_key_ref, pauses delivery, resets lifecycle, and audits', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 7, tenant_id: 100 }]); // getRow
    h.dbQuery.mockResolvedValue({}); // UPDATE
    const svc = makeSvc();
    vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7 });
    await svc.rotateKey(7, TENANT_A);
    const upd = h.dbQuery.mock.calls.find((c) =>
      /UPDATE integrations[\s\S]*signing_key_ref/i.test(c[0] as string),
    );
    expect(upd).toBeTruthy();
    expect(upd![0]).toMatch(/status = 'PENDING'/);
    expect(upd![0]).toMatch(/setup_status = 'AWAITING_RECEIVER_REGISTRATION'/);
    expect(typeof upd![1][0]).toBe('string'); // a fresh ref param
    expect((upd![1][0] as string).length).toBeGreaterThan(10);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'INTEGRATION_KEY_ROTATED' }),
    );
  });
});
