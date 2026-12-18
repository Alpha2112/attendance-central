/* eslint-disable @typescript-eslint/no-explicit-any */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';

/**
 * Subscription enforcement on /mappings:
 *  - single mapping writes (create/edit/delete) are CORE on every plan but need
 *    an active subscription; a platform admin in a workspace is allowed + audited;
 *  - both bulk endpoints (validate + import) need the `mappings.bulk_import`
 *    permission AND the `bulk_import` plan feature (FeatureGuard);
 *  - a tenant can't probe organization ids: unknown org → same 404 as foreign.
 */

const h = vi.hoisted(() => ({
  orgFindById: vi.fn(),
  orgFindByCode: vi.fn(),
  deviceFindById: vi.fn(),
  deviceListByOrg: vi.fn(),
  mappingFindById: vi.fn(),
  mappingCreateOrUpdate: vi.fn(),
  mappingUpdate: vi.fn(),
  mappingDelete: vi.fn(),
  mappingFindAll: vi.fn(),
  deviceFindByOrgAndCode: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  DeviceEmployeeMappingRepository: class {
    findById = h.mappingFindById;
    createOrUpdate = h.mappingCreateOrUpdate;
    update = h.mappingUpdate;
    delete = h.mappingDelete;
    findAll = h.mappingFindAll;
  },
  DeviceRepository: class {
    findById = h.deviceFindById;
    listByOrg = h.deviceListByOrg;
    findByOrgAndCode = h.deviceFindByOrgAndCode;
  },
  OrganizationRepository: class {
    findById = h.orgFindById;
    findByCode = h.orgFindByCode;
  },
}));

const { MappingsService } = await import('../modules/mappings/mappings.service.js');
const { MappingsController } = await import('../modules/mappings/mappings.controller.js');
const { FeatureGuard, REQUIRE_FEATURE_KEY } =
  await import('../modules/entitlements/feature.guard.js');
const { PERMISSIONS_KEY } = await import('../modules/auth/decorators.js');
const { SUBSCRIPTION_OVERRIDE_ACTION } = await import('../modules/entitlements/override-audit.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
let expired = false;
const entitlements = {
  activeViolation: vi.fn(async () =>
    expired ? { message: 'expired', error: 'SUBSCRIPTION_EXPIRED', planCode: 'FREE' } : null,
  ),
};
const audit = { record: vi.fn() };
const svc = () =>
  new MappingsService({} as never, logger as never, entitlements as never, audit as never);

const TENANT = { userId: 7, scope: 'TENANT', tenantId: 11, organizationId: 21 } as any;
const ADMIN_IN_WS = {
  userId: 1,
  scope: 'PLATFORM',
  tenantId: 3,
  organizationId: 21,
  workspaceTenantId: 11,
} as any;
const ADMIN_UNCONFINED = { userId: 1, scope: 'PLATFORM', tenantId: 3, organizationId: 1 } as any;

const mapping = { id: 10, tenant_id: 11, organization_id: 21, device_id: 57, metadata: {} };
const dto = {
  organizationId: 21,
  deviceId: 57,
  externalEmployeeId: 'E1',
  vendorUserId: '1',
} as any;

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'OK';
  } catch (e) {
    expect(e).toBeInstanceOf(ForbiddenException);
    return ((e as ForbiddenException).getResponse() as { error: string }).error;
  }
};

beforeEach(() => {
  vi.clearAllMocks();
  expired = false;
  h.orgFindById.mockImplementation(async (id: number) =>
    id === 21 ? { id: 21, code: 'ORG-A', name: 'A', tenant_id: 11 } : null,
  );
  h.orgFindByCode.mockResolvedValue(null);
  h.deviceFindById.mockResolvedValue({ id: 57, tenant_id: 11 });
  h.mappingFindById.mockResolvedValue(mapping);
  h.mappingCreateOrUpdate.mockResolvedValue(10);
  h.mappingUpdate.mockResolvedValue(undefined);
  h.mappingDelete.mockResolvedValue(undefined);
});

describe('single mapping writes (core on every plan)', () => {
  it('active subscription: create / edit / delete work', async () => {
    expect(await code(svc().create(dto, TENANT))).toBe('OK');
    expect(await code(svc().update(10, { status: 'INACTIVE' } as any, TENANT))).toBe('OK');
    expect(await code(svc().delete(10, TENANT))).toBe('OK');
  });

  it('expired: create / edit / status toggle / delete are all blocked', async () => {
    expired = true;
    expect(await code(svc().create(dto, TENANT))).toBe('SUBSCRIPTION_EXPIRED');
    expect(await code(svc().update(10, { status: 'INACTIVE' } as any, TENANT))).toBe(
      'SUBSCRIPTION_EXPIRED',
    );
    expect(await code(svc().delete(10, TENANT))).toBe('SUBSCRIPTION_EXPIRED');
    expect(h.mappingCreateOrUpdate).not.toHaveBeenCalled();
    expect(h.mappingUpdate).not.toHaveBeenCalled();
    expect(h.mappingDelete).not.toHaveBeenCalled();
  });

  it('expired + platform admin in workspace: allowed and audited per write', async () => {
    expired = true;
    expect(await code(svc().create(dto, ADMIN_IN_WS))).toBe('OK');
    expect(await code(svc().delete(10, ADMIN_IN_WS))).toBe('OK');
    expect(audit.record).toHaveBeenCalledTimes(2);
    expect(audit.record.mock.calls[0]![0]).toMatchObject({
      action: SUBSCRIPTION_OVERRIDE_ACTION,
      tenantId: 11,
      actorId: '1',
      resourceId: 'mappings.create',
    });
    expect(audit.record.mock.calls[1]![0].resourceId).toBe('mappings.delete');
  });

  it('unconfined platform admin: no subscription check, no audit', async () => {
    expired = true;
    expect(await code(svc().create(dto, ADMIN_UNCONFINED))).toBe('OK');
    expect(entitlements.activeViolation).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('a foreign mapping is still 404 before any subscription check', async () => {
    h.mappingFindById.mockResolvedValue({ ...mapping, tenant_id: 99 });
    expired = true;
    await expect(svc().delete(10, TENANT)).rejects.toBeInstanceOf(NotFoundException);
    expect(entitlements.activeViolation).not.toHaveBeenCalled();
  });
});

describe('organization ids cannot be probed', () => {
  it('tenant: unknown org id → same 404 as a foreign org', async () => {
    const unknown = await svc()
      .create({ ...dto, organizationId: 424242 }, TENANT)
      .catch((e) => e);
    h.orgFindById.mockImplementation(async (id: number) => ({ id, tenant_id: 99 }));
    const foreign = await svc()
      .create({ ...dto, organizationId: 31 }, TENANT)
      .catch((e) => e);
    expect(unknown).toBeInstanceOf(NotFoundException);
    expect(foreign).toBeInstanceOf(NotFoundException);
    expect(unknown.message).toBe(foreign.message);
  });

  it('tenant: unknown org code → 404; on update too', async () => {
    await expect(svc().create({ ...dto, organizationId: 'NOPE' }, TENANT)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      svc().update(10, { organizationId: 424242 } as any, TENANT),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('legacy no-context call keeps the descriptive 400', async () => {
    await expect(svc().create({ ...dto, organizationId: 424242 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('device code resolution never silently picks another terminal', () => {
  beforeEach(() => {
    h.deviceFindByOrgAndCode.mockResolvedValue(null); // unknown code
    h.deviceListByOrg.mockResolvedValue([{ id: 57, tenant_id: 11 }]);
  });

  it('create: unknown device code is rejected (no fallback to the org’s first device)', async () => {
    const { deviceId: _omit, ...noId } = dto;
    await expect(svc().create({ ...noId, deviceCode: 'NOPE' }, TENANT)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(h.deviceListByOrg).not.toHaveBeenCalled();
    expect(h.mappingCreateOrUpdate).not.toHaveBeenCalled();
  });

  it('create: legacy no-context call gets a descriptive 400', async () => {
    const { deviceId: _omit, ...noId } = dto;
    await expect(svc().create({ ...noId, deviceCode: 'NOPE' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('create: no device given at all still uses the org’s first device', async () => {
    const { deviceId: _omit, ...noId } = dto;
    expect(await code(svc().create(noId, TENANT))).toBe('OK');
    expect(h.mappingCreateOrUpdate).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 57 }));
  });

  it('update: unknown device code is rejected instead of being ignored', async () => {
    await expect(svc().update(10, { deviceCode: 'NOPE' } as any, TENANT)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(h.mappingUpdate).not.toHaveBeenCalled();
  });

  it('update: a known device code re-binds the terminal', async () => {
    h.deviceFindByOrgAndCode.mockResolvedValue({ id: 58, tenant_id: 11 });
    h.deviceFindById.mockResolvedValue({ id: 58, tenant_id: 11 });
    expect(await code(svc().update(10, { deviceCode: 'DEV-B' } as any, TENANT))).toBe('OK');
    expect(h.mappingUpdate).toHaveBeenCalledWith(10, expect.objectContaining({ deviceId: 58 }));
  });
});

describe('list is tenant-scoped in SQL', () => {
  beforeEach(() => h.mappingFindAll.mockResolvedValue([{ id: 1, tenant_id: 11 }]));

  it('tenant: queries with its tenant id', async () => {
    await svc().findAll(undefined, TENANT);
    expect(h.mappingFindAll).toHaveBeenCalledWith(undefined, 11);
  });

  it('defence in depth: a stray foreign row is still filtered out', async () => {
    h.mappingFindAll.mockResolvedValue([
      { id: 1, tenant_id: 11 },
      { id: 2, tenant_id: 99 },
    ]);
    const rows = await svc().findAll(undefined, TENANT);
    expect(rows.map((r) => r.id)).toEqual([1]);
  });

  it('unconfined platform admin: unscoped query', async () => {
    await svc().findAll(undefined, ADMIN_UNCONFINED);
    expect(h.mappingFindAll).toHaveBeenCalledWith(undefined);
  });
});

describe('bulk endpoints: permission + plan feature', () => {
  const proto = MappingsController.prototype as any;
  for (const handler of ['validateBulk', 'importBulk']) {
    it(`${handler} requires mappings.bulk_import + bulk_import feature`, () => {
      const fn = proto[handler];
      expect(Reflect.getMetadata(PERMISSIONS_KEY, fn)).toEqual(['mappings.bulk_import']);
      expect(Reflect.getMetadata(REQUIRE_FEATURE_KEY, fn)).toBe('bulk_import');
      expect(Reflect.getMetadata(GUARDS_METADATA, fn)).toContain(FeatureGuard);
    });
  }

  it('single create stays on mappings.create with no plan feature', () => {
    const fn = proto.createMapping;
    expect(Reflect.getMetadata(PERMISSIONS_KEY, fn)).toEqual(['mappings.create']);
    expect(Reflect.getMetadata(REQUIRE_FEATURE_KEY, fn)).toBeUndefined();
  });
});
