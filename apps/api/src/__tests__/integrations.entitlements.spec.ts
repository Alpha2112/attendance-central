/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';

/**
 * Subscription enforcement on integration writes (/integrations page). The plan
 * feature is `webhooks`; an expired plan or a plan without it:
 *  - BLOCKS edit, setup progress / re-enable, rotate key, test send, reachability test;
 *  - ALLOWS access-removal: disable / revoke / fail (setup), pause/disable status, delete;
 *  - a platform admin inside the workspace is allowed but audited (SUBSCRIPTION_OVERRIDE);
 *  - an unconfined platform admin / no tenant context is untouched;
 *  - a foreign integration is still a 404 BEFORE any plan check (no existence leak).
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn() }));

vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));
vi.mock('@attendance/integration', () => ({
  WebhookSigner: class {
    hmacSecret = () => 'secret';
    sign = () => ({ header: 'sig' });
    ed25519PublicKey = () => ({ pem: 'pem' });
  },
}));

const { IntegrationsService } = await import('../modules/integrations/integrations.service.js');
const { SUBSCRIPTION_OVERRIDE_ACTION } = await import('../modules/entitlements/override-audit.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
const audit = { record: vi.fn() } as any;

let violation: { message: string; error: string; details?: any; planCode: string } | null = null;
const entitlements = { featureViolation: vi.fn(async () => violation) } as any;

const TENANT = { userId: 5, organizationId: 10, tenantId: 100, scope: 'TENANT' as const };
const ADMIN_IN_WS = {
  userId: 9,
  organizationId: 10,
  tenantId: 3,
  scope: 'PLATFORM' as const,
  workspaceTenantId: 100,
};
const ADMIN_UNCONFINED = { userId: 9, organizationId: 1, tenantId: 3, scope: 'PLATFORM' as const };

const ROW = {
  id: 7,
  tenant_id: 100,
  organization_id: 10,
  setup_status: 'ACTIVE',
  endpoint_url: 'http://127.0.0.1:9/never',
  auth_type: 'HMAC_SHA256',
  timeout_ms: 50,
  signing_key_ref: 'k',
};

const makeSvc = () => {
  const svc = new IntegrationsService({ query: h.dbQuery } as any, logger, audit, entitlements);
  vi.spyOn(svc as any, 'getDetail').mockResolvedValue({ id: 7 });
  // Outbound HTTP is stubbed — the concern is whether it is ALLOWED to happen.
  vi.spyOn(svc as any, 'httpPost').mockResolvedValue({ statusCode: 200, body: 'ok' });
  return svc;
};

const writes = () =>
  h.dbQuery.mock.calls.filter((c) => /^\s*(UPDATE|DELETE|INSERT)/i.test(String(c[0])));

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'OK';
  } catch (e) {
    if (e instanceof ForbiddenException) {
      return ((e as ForbiddenException).getResponse() as { error: string }).error;
    }
    throw e;
  }
};

const EXPIRED = { message: 'expired', error: 'SUBSCRIPTION_EXPIRED', planCode: 'PRO' };
const NO_FEATURE = {
  message: 'no feature',
  error: 'FEATURE_NOT_IN_PLAN',
  details: { feature: 'webhooks' },
  planCode: 'FREE',
};

beforeEach(() => {
  vi.clearAllMocks();
  violation = null;
  // getRow → the owned row; everything else → an empty OK result.
  h.dbQuery.mockImplementation(async (sql: string) =>
    /FROM integrations WHERE id = \?/i.test(sql) ? [{ ...ROW }] : [],
  );
});

describe.each([
  ['expired plan', EXPIRED],
  ['plan without webhooks', NO_FEATURE],
])('restricted tenant (%s)', (_label, v) => {
  beforeEach(() => {
    violation = v;
  });

  it('blocks edit, setup progress / re-enable, rotate key, test send and reachability test', async () => {
    const svc = makeSvc();
    const err = v.error;
    expect(await code(svc.update(7, { name: 'x' } as any, TENANT))).toBe(err);
    expect(await code(svc.update(7, { status: 'ACTIVE' } as any, TENANT))).toBe(err);
    expect(await code(svc.advanceSetup(7, 'ACTIVE', { ...TENANT } as any))).toBe('OK'); // idempotent no-op
    h.dbQuery.mockImplementation(async (sql: string) =>
      /FROM integrations WHERE id = \?/i.test(sql) ? [{ ...ROW, setup_status: 'DISABLED' }] : [],
    );
    expect(await code(svc.advanceSetup(7, 'ACTIVE', TENANT))).toBe(err); // Re-enable
    expect(await code(svc.rotateKey(7, TENANT))).toBe(err);
    expect(await code(svc.testDispatch(7, TENANT))).toBe(err);
    expect(
      await code(svc.testReachability('http://x.test/hook', 'HMAC_SHA256', 7, 50, TENANT)),
    ).toBe(err);
    expect(
      await code(svc.testReachability('http://x.test/hook', 'HMAC_SHA256', undefined, 50, TENANT)),
    ).toBe(err);
    expect(writes()).toHaveLength(0);
    expect((svc as any).httpPost).not.toHaveBeenCalled();
  });

  it('allows access removal: disable / revoke (setup), pause / disable (status), delete', async () => {
    const svc = makeSvc();
    expect(await code(svc.advanceSetup(7, 'DISABLED', TENANT))).toBe('OK');
    expect(await code(svc.advanceSetup(7, 'REVOKED', TENANT))).toBe('OK');
    expect(await code(svc.update(7, { status: 'PAUSED' } as any, TENANT))).toBe('OK');
    expect(await code(svc.update(7, { status: 'DISABLED' } as any, TENANT))).toBe('OK');
    expect(await code(svc.remove(7, TENANT))).toBe('OK');
    expect(entitlements.featureViolation).not.toHaveBeenCalled();
  });

  it('a halt status mixed with other changes is NOT access removal → blocked', async () => {
    expect(await code(makeSvc().update(7, { status: 'DISABLED', name: 'y' } as any, TENANT))).toBe(
      v.error,
    );
  });
});

describe('within plan', () => {
  it('allows every write and checks the `webhooks` feature for the row tenant', async () => {
    const svc = makeSvc();
    expect(await code(svc.update(7, { name: 'x' } as any, TENANT))).toBe('OK');
    expect(await code(svc.testDispatch(7, TENANT))).toBe('OK');
    expect(await code(svc.rotateKey(7, TENANT))).toBe('OK');
    expect(entitlements.featureViolation).toHaveBeenCalledWith(100, 'webhooks');
    expect(
      audit.record.mock.calls.some((c: any[]) => c[0].action === SUBSCRIPTION_OVERRIDE_ACTION),
    ).toBe(false);
  });
});

describe('platform admin', () => {
  it('inside the workspace on a restricted plan: allowed, audited as SUBSCRIPTION_OVERRIDE', async () => {
    violation = NO_FEATURE;
    expect(await code(makeSvc().testDispatch(7, ADMIN_IN_WS as any))).toBe('OK');
    const entry = audit.record.mock.calls
      .map((c: any[]) => c[0])
      .find((e: any) => e.action === SUBSCRIPTION_OVERRIDE_ACTION);
    expect(entry).toMatchObject({
      tenantId: 100,
      actorId: '9',
      resourceType: 'feature',
      resourceId: 'webhooks',
    });
    expect(entry.afterState).toMatchObject({
      reason: 'FEATURE_NOT_IN_PLAN',
      action: 'integrations.test',
    });
  });

  it('unconfined (no workspace): no plan check at all', async () => {
    violation = EXPIRED;
    expect(await code(makeSvc().update(7, { name: 'x' } as any, ADMIN_UNCONFINED as any))).toBe(
      'OK',
    );
    expect(entitlements.featureViolation).not.toHaveBeenCalled();
  });
});

it('a foreign integration is 404 before any plan check (no existence oracle)', async () => {
  violation = EXPIRED;
  h.dbQuery.mockResolvedValue([]); // getRow finds nothing for this tenant
  await expect(makeSvc().testDispatch(7, TENANT)).rejects.toBeInstanceOf(NotFoundException);
  expect(entitlements.featureViolation).not.toHaveBeenCalled();
});
