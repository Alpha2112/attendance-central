import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException, ForbiddenException } from '@nestjs/common';

/**
 * Tenant isolation for roles (SaaS Phase 1 full coverage). Global/system roles
 * (organization_id NULL) are shared and visible to every tenant but only the
 * platform may mutate them; a tenant's own roles are private to that tenant.
 */

const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  roleList: vi.fn(),
  roleFindById: vi.fn(),
  roleFindByCode: vi.fn(),
  roleCreate: vi.fn(),
  rolePermIds: vi.fn(),
  roleUserCount: vi.fn(),
  roleSetPermissions: vi.fn(),
  roleUpdate: vi.fn(),
  roleDelete: vi.fn(),
  permListByIds: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  RoleRepository: class {
    list = h.roleList;
    findById = h.roleFindById;
    findByCode = h.roleFindByCode;
    create = h.roleCreate;
    getPermissionIds = h.rolePermIds;
    userCount = h.roleUserCount;
    setPermissions = h.roleSetPermissions;
    update = h.roleUpdate;
    delete = h.roleDelete;
  },
  PermissionRepository: class {
    list = vi.fn();
    listByIds = h.permListByIds;
  },
}));

const { RolesService } = await import('../modules/roles/roles.service.js');

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = { query: h.dbQuery } as any;
/* eslint-enable @typescript-eslint/no-explicit-any */

// Tenant A owns organization 10.
const TENANT_A = { userId: 1, organizationId: 10, tenantId: 100, scope: 'TENANT' as const };

const GLOBAL_ROLE = { id: 1, code: 'ADMIN', name: 'Admin', organization_id: null, is_system: 1 };
const TENANT_A_ROLE = { id: 2, code: 'A_OPS', name: 'A Ops', organization_id: 10, is_system: 0 };
const TENANT_B_ROLE = { id: 3, code: 'B_OPS', name: 'B Ops', organization_id: 20, is_system: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  h.dbQuery.mockResolvedValue([{ id: 10 }]); // tenant A's org ids
  h.rolePermIds.mockResolvedValue([]);
  h.roleUserCount.mockResolvedValue(0);
});

describe('RolesService tenant isolation', () => {
  it('lists shared global roles + the tenant’s own, never another tenant’s', async () => {
    h.roleList.mockResolvedValue([GLOBAL_ROLE, TENANT_A_ROLE, TENANT_B_ROLE]);
    const svc = new RolesService(db);
    const rows = await svc.list(TENANT_A);
    const codes = rows.map((r) => r.code).sort();
    expect(codes).toEqual(['ADMIN', 'A_OPS'].sort());
    expect(codes).not.toContain('B_OPS');
  });

  it('cannot read another tenant’s role (404)', async () => {
    h.roleFindById.mockResolvedValue(TENANT_B_ROLE);
    const svc = new RolesService(db);
    await expect(svc.getOne(3, TENANT_A)).rejects.toThrow(NotFoundException);
  });

  it('cannot mutate a shared global role (404 — platform-managed)', async () => {
    h.roleFindById.mockResolvedValue(GLOBAL_ROLE);
    const svc = new RolesService(db);
    await expect(svc.update(1, { name: 'x' }, TENANT_A)).rejects.toThrow(NotFoundException);
  });

  it('stamps a tenant’s new role with its home organization', async () => {
    h.roleFindByCode.mockResolvedValue(null);
    h.roleCreate.mockResolvedValue(42);
    h.roleFindById.mockResolvedValue({ ...TENANT_A_ROLE, id: 42 });
    const svc = new RolesService(db);
    await svc.create({ code: 'NEW', name: 'New Role' }, TENANT_A);
    expect(h.roleCreate).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 10, isSystem: false }),
    );
  });

  it('can manage its own tenant role', async () => {
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE);
    const svc = new RolesService(db);
    await expect(svc.update(2, { name: 'renamed' }, TENANT_A)).resolves.toBeTruthy();
    expect(h.roleUpdate).toHaveBeenCalled();
  });
});

describe('RolesService — platform admin confined to a workspace', () => {
  // A super admin acting inside tenant 100's workspace host (owns org 10).
  const PLATFORM_IN_WS = {
    userId: 9,
    organizationId: 10,
    tenantId: 3,
    scope: 'PLATFORM' as const,
    workspaceTenantId: 100,
  };

  it('is DATA-confined: cannot read another tenant’s role (404)', async () => {
    h.roleFindById.mockResolvedValue(TENANT_B_ROLE); // org 20, outside the workspace
    const svc = new RolesService(db);
    await expect(svc.getOne(3, PLATFORM_IN_WS)).rejects.toThrow(NotFoundException);
  });

  it('keeps ROLE POWERS: can still read a platform/global role', async () => {
    h.roleFindById.mockResolvedValue(GLOBAL_ROLE); // org null, platform role
    const svc = new RolesService(db);
    await expect(svc.getOne(1, PLATFORM_IN_WS)).resolves.toMatchObject({ code: 'ADMIN' });
  });

  it('keeps ROLE POWERS: can grant a platform permission to a workspace role', async () => {
    h.dbQuery.mockImplementation((sql: string) =>
      /FROM organizations WHERE tenant_id/i.test(sql)
        ? Promise.resolve([{ id: 10 }])
        : Promise.resolve([]),
    );
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE); // org 10, inside the workspace
    h.permListByIds.mockResolvedValue([{ id: 99, code: 'platform.analytics' }]);
    const svc = new RolesService(db);
    await expect(svc.setPermissions(2, [99], PLATFORM_IN_WS)).resolves.toBeTruthy();
    // The tenant perm-cap probe must NOT run for a platform admin.
    expect(h.dbQuery.mock.calls.some((c) => /TENANT_ADMIN/.test(String(c[0])))).toBe(false);
    expect(h.roleSetPermissions).toHaveBeenCalledWith(2, [99]);
  });

  it('is DATA-confined: cannot mutate a shared/global role (404)', async () => {
    h.roleFindById.mockResolvedValue(GLOBAL_ROLE); // org null
    const svc = new RolesService(db);
    await expect(svc.update(1, { name: 'x' }, PLATFORM_IN_WS)).rejects.toThrow(NotFoundException);
  });
});

describe('RolesService tenant role authoring (tenant-level perms only)', () => {
  it('lets a tenant grant a tenant-level permission to its own role', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (/FROM organizations WHERE tenant_id/i.test(sql)) return Promise.resolve([{ id: 10 }]);
      if (/TENANT_ADMIN/.test(sql))
        return Promise.resolve([{ code: 'devices.view' }, { code: 'users.view' }]);
      return Promise.resolve([]);
    });
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE);
    h.permListByIds.mockResolvedValue([{ id: 5, code: 'devices.view' }]);
    h.rolePermIds.mockResolvedValue([5]);
    const svc = new RolesService(db);
    const out = await svc.setPermissions(2, [5], TENANT_A);
    expect(out).toBeTruthy();
    expect(h.roleSetPermissions).toHaveBeenCalledWith(2, [5]);
  });

  it('blocks a tenant from granting a platform permission to its role (403)', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (/FROM organizations WHERE tenant_id/i.test(sql)) return Promise.resolve([{ id: 10 }]);
      if (/TENANT_ADMIN/.test(sql))
        return Promise.resolve([{ code: 'devices.view' }, { code: 'users.view' }]);
      return Promise.resolve([]);
    });
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE);
    h.permListByIds.mockResolvedValue([{ id: 99, code: 'platform.analytics' }]);
    const svc = new RolesService(db);
    await expect(svc.setPermissions(2, [99], TENANT_A)).rejects.toThrow(ForbiddenException);
    expect(h.roleSetPermissions).not.toHaveBeenCalled();
  });
});
