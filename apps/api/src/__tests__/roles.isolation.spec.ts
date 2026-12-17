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
  rolePermCounts: vi.fn(),
  roleUserCounts: vi.fn(),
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
    permissionCounts = h.rolePermCounts;
    userCounts = h.roleUserCounts;
    setPermissions = h.roleSetPermissions;
    update = h.roleUpdate;
    delete = h.roleDelete;
  },
  PLATFORM_ONLY_PERMISSION_CODES: ['platform.analytics', 'tenants.create', 'plans.edit'],
  PermissionRepository: class {
    list = vi.fn();
    listByIds = h.permListByIds;
  },
}));

const { RolesService } = await import('../modules/roles/roles.service.js');

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = { query: h.dbQuery } as any;
// Subscription is active unless a test says otherwise.
const planOk = { activeViolation: vi.fn(async () => null) } as any;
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
  h.rolePermCounts.mockResolvedValue(new Map());
  h.roleUserCounts.mockResolvedValue(new Map());
});

describe('RolesService tenant isolation', () => {
  it('lists shared global roles + the tenant’s own, never another tenant’s', async () => {
    h.roleList.mockResolvedValue([GLOBAL_ROLE, TENANT_A_ROLE, TENANT_B_ROLE]);
    const svc = new RolesService(db, planOk);
    const rows = await svc.list(TENANT_A);
    const codes = rows.map((r) => r.code).sort();
    expect(codes).toEqual(['ADMIN', 'A_OPS'].sort());
    expect(codes).not.toContain('B_OPS');
  });

  it('cannot read another tenant’s role (404)', async () => {
    h.roleFindById.mockResolvedValue(TENANT_B_ROLE);
    const svc = new RolesService(db, planOk);
    await expect(svc.getOne(3, TENANT_A)).rejects.toThrow(NotFoundException);
  });

  it('cannot mutate a shared global role (404 — platform-managed)', async () => {
    h.roleFindById.mockResolvedValue(GLOBAL_ROLE);
    const svc = new RolesService(db, planOk);
    await expect(svc.update(1, { name: 'x' }, TENANT_A)).rejects.toThrow(NotFoundException);
  });

  it('stamps a tenant’s new role with its home organization', async () => {
    h.roleFindByCode.mockResolvedValue(null);
    h.roleCreate.mockResolvedValue(42);
    h.roleFindById.mockResolvedValue({ ...TENANT_A_ROLE, id: 42 });
    const svc = new RolesService(db, planOk);
    await svc.create({ code: 'NEW', name: 'New Role' }, TENANT_A);
    expect(h.roleCreate).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 10, isSystem: false }),
    );
  });

  it('can manage its own tenant role', async () => {
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE);
    const svc = new RolesService(db, planOk);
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
    const svc = new RolesService(db, planOk);
    await expect(svc.getOne(3, PLATFORM_IN_WS)).rejects.toThrow(NotFoundException);
  });

  it('keeps ROLE POWERS: can still read a platform/global role', async () => {
    h.roleFindById.mockResolvedValue(GLOBAL_ROLE); // org null, platform role
    const svc = new RolesService(db, planOk);
    await expect(svc.getOne(1, PLATFORM_IN_WS)).resolves.toMatchObject({ code: 'ADMIN' });
  });

  it('can NOT grant a platform permission to a workspace-owned role (workspace roles stay tenant-level)', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (/FROM organizations WHERE tenant_id/i.test(sql)) return Promise.resolve([{ id: 10 }]);
      if (/TENANT_ADMIN/.test(sql)) return Promise.resolve([{ code: 'devices.view' }]);
      return Promise.resolve([]);
    });
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE); // org 10, inside the workspace
    h.permListByIds.mockResolvedValue([{ id: 99, code: 'platform.analytics' }]);
    const svc = new RolesService(db, planOk);
    await expect(svc.setPermissions(2, [99], PLATFORM_IN_WS)).rejects.toThrow(
      /workspace role can only hold tenant-level permissions/,
    );
    expect(h.roleSetPermissions).not.toHaveBeenCalled();
  });

  it('platform admins are NOT bound by the no-escalation rule', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (/FROM organizations WHERE tenant_id/i.test(sql)) return Promise.resolve([{ id: 10 }]);
      if (/TENANT_ADMIN/.test(sql)) return Promise.resolve([{ code: 'devices.view' }]);
      return Promise.resolve([]);
    });
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE);
    h.permListByIds.mockResolvedValue([{ id: 5, code: 'devices.view' }]);
    const svc = new RolesService(db, planOk);
    await expect(svc.setPermissions(2, [5], PLATFORM_IN_WS)).resolves.toBeTruthy();
    expect(h.dbQuery.mock.calls.some((c) => /FROM user_roles/.test(String(c[0])))).toBe(false);
  });

  it('is DATA-confined: cannot mutate a shared/global role (404)', async () => {
    h.roleFindById.mockResolvedValue(GLOBAL_ROLE); // org null
    const svc = new RolesService(db, planOk);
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
    const svc = new RolesService(db, planOk);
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
    const svc = new RolesService(db, planOk);
    await expect(svc.setPermissions(2, [99], TENANT_A)).rejects.toThrow(ForbiddenException);
    expect(h.roleSetPermissions).not.toHaveBeenCalled();
  });
});

describe('RolesService — /roles page hardening', () => {
  const PLATFORM_IN_WS = {
    userId: 9,
    organizationId: 10,
    tenantId: 3,
    scope: 'PLATFORM' as const,
    workspaceTenantId: 100,
  };
  const expired = {
    message: 'Your subscription has expired.',
    error: 'SUBSCRIPTION_EXPIRED',
    planCode: 'PRO',
  };
  const planExpired = () => ({ activeViolation: vi.fn(async () => expired) }) as never;
  const audit = { record: vi.fn() };
  /** db mock: org ids, TENANT_ADMIN set, caller's held permissions. */
  const mockDb = (held: string[], tenantSet = ['devices.view', 'users.view', 'roles.view']) =>
    h.dbQuery.mockImplementation((sql: string) => {
      if (/FROM organizations WHERE tenant_id/i.test(sql)) return Promise.resolve([{ id: 10 }]);
      if (/FROM user_roles/i.test(sql)) return Promise.resolve(held.map((code) => ({ code })));
      if (/TENANT_ADMIN/.test(sql)) return Promise.resolve(tenantSet.map((code) => ({ code })));
      return Promise.resolve([]);
    });

  it('A: expired tenant cannot create, rename, or ADD permissions (403)', async () => {
    mockDb(['devices.view', 'users.view']);
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE);
    h.rolePermIds.mockResolvedValue([5]);
    h.permListByIds.mockResolvedValue([
      { id: 5, code: 'devices.view' },
      { id: 6, code: 'users.view' },
    ]);
    const svc = new RolesService(db, planExpired());
    await expect(svc.create({ code: 'X', name: 'X' }, TENANT_A)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(svc.update(2, { name: 'y' }, TENANT_A)).rejects.toThrow(ForbiddenException);
    await expect(svc.setPermissions(2, [5, 6], TENANT_A)).rejects.toThrow(ForbiddenException);
    expect(h.roleCreate).not.toHaveBeenCalled();
    expect(h.roleUpdate).not.toHaveBeenCalled();
    expect(h.roleSetPermissions).not.toHaveBeenCalled();
  });

  it('A: expired tenant may still NARROW permissions and delete an unused role', async () => {
    mockDb(['devices.view']);
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE);
    h.rolePermIds.mockResolvedValue([5, 6]);
    h.permListByIds.mockResolvedValue([{ id: 5, code: 'devices.view' }]);
    const svc = new RolesService(db, planExpired());
    await expect(svc.setPermissions(2, [5], TENANT_A)).resolves.toBeTruthy();
    expect(h.roleSetPermissions).toHaveBeenCalledWith(2, [5]);
    await expect(svc.remove(2, TENANT_A)).resolves.toEqual({ success: true });
  });

  it('A: a foreign role is still 404 before the expiry check', async () => {
    mockDb([]);
    h.roleFindById.mockResolvedValue(TENANT_B_ROLE);
    const svc = new RolesService(db, planExpired());
    await expect(svc.update(3, { name: 'y' }, TENANT_A)).rejects.toThrow(NotFoundException);
  });

  it('A: platform admin in the workspace is allowed on an expired plan, audited', async () => {
    mockDb([]);
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE);
    const svc = new RolesService(db, planExpired(), audit as never);
    await expect(svc.update(2, { name: 'y' }, PLATFORM_IN_WS)).resolves.toBeTruthy();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SUBSCRIPTION_OVERRIDE', resourceId: 'roles.update' }),
    );
  });

  it('B: a tenant user cannot grant a permission they do not hold', async () => {
    mockDb(['roles.view', 'roles.assign_permissions']); // does NOT hold users.view
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE);
    h.rolePermIds.mockResolvedValue([]);
    h.permListByIds.mockResolvedValue([{ id: 6, code: 'users.view' }]);
    const svc = new RolesService(db, planOk);
    await expect(svc.setPermissions(2, [6], TENANT_A)).rejects.toThrow(
      /only grant permissions you hold yourself.*users\.view/,
    );
    expect(h.roleSetPermissions).not.toHaveBeenCalled();
  });

  it('B: keeping an existing permission the caller lacks is fine (only additions are checked)', async () => {
    mockDb(['devices.view']);
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE);
    h.rolePermIds.mockResolvedValue([6]); // role already has users.view
    h.permListByIds.mockResolvedValue([
      { id: 5, code: 'devices.view' },
      { id: 6, code: 'users.view' },
    ]);
    const svc = new RolesService(db, planOk);
    await expect(svc.setPermissions(2, [5, 6], TENANT_A)).resolves.toBeTruthy();
  });

  it('B: create also applies the no-escalation rule', async () => {
    mockDb(['roles.create']);
    h.roleFindByCode.mockResolvedValue(null);
    h.roleCreate.mockResolvedValue(50);
    h.permListByIds.mockResolvedValue([{ id: 5, code: 'devices.view' }]);
    const svc = new RolesService(db, planOk);
    await expect(
      svc.create({ code: 'NEW', name: 'New', permissionIds: [5] }, TENANT_A),
    ).rejects.toThrow(/hold yourself/);
  });

  it('D: TENANT_ADMIN is matched as the global system role, not by code alone', async () => {
    mockDb(['devices.view']);
    h.roleFindById.mockResolvedValue(TENANT_A_ROLE);
    h.rolePermIds.mockResolvedValue([]);
    h.permListByIds.mockResolvedValue([{ id: 5, code: 'devices.view' }]);
    await new RolesService(db, planOk).setPermissions(2, [5], TENANT_A);
    const capSql = h.dbQuery.mock.calls
      .map((c) => String(c[0]))
      .find((q) => /TENANT_ADMIN/.test(q));
    expect(capSql).toMatch(/is_system = 1 AND r\.organization_id IS NULL/);
  });

  it('E: a taken role code does not reveal that another tenant uses it', async () => {
    mockDb([]);
    h.roleFindByCode.mockResolvedValue(TENANT_B_ROLE);
    const svc = new RolesService(db, planOk);
    const err = await svc.create({ code: 'B_OPS', name: 'x' }, TENANT_A).catch((e) => e);
    expect(String(err.message)).toMatch(/isn’t available/);
    expect(String(err.message)).not.toMatch(/B_OPS|already exists/);
  });

  it('F: editable flag — own role true, shared/global role false for a tenant', async () => {
    mockDb([]);
    h.roleList.mockResolvedValue([GLOBAL_ROLE, TENANT_A_ROLE]);
    const svc = new RolesService(db, planOk);
    vi.spyOn(svc as never, 'platformRoleIds' as never).mockResolvedValue(new Set() as never);
    const list = await svc.list(TENANT_A);
    expect(list.find((r) => r.id === 1)?.editable).toBe(false);
    expect(list.find((r) => r.id === 2)?.editable).toBe(true);
  });
});

describe('RolesService — shared-role guard rails + batched counts', () => {
  const PLATFORM = { userId: 1, organizationId: 1, tenantId: 1, scope: 'PLATFORM' as const };
  const TENANT_ADMIN = {
    id: 7,
    code: 'TENANT_ADMIN',
    name: 'Tenant Admin',
    organization_id: null,
    is_system: 1,
  };
  const audit = { record: vi.fn() };
  /** db mock: impact query returns the given users/tenants. */
  const mockImpact = (users: number, tenants: number) =>
    h.dbQuery.mockImplementation((sql: string) => {
      if (/COUNT\(DISTINCT o\.tenant_id\)/.test(sql)) return Promise.resolve([{ users, tenants }]);
      return Promise.resolve([]);
    });

  it('list issues ONE batched count call each, not two per role', async () => {
    h.roleList.mockResolvedValue([GLOBAL_ROLE, TENANT_A_ROLE]);
    h.rolePermCounts.mockResolvedValue(
      new Map([
        [1, 12],
        [2, 3],
      ]),
    );
    h.roleUserCounts.mockResolvedValue(new Map([[1, 4]]));
    const svc = new RolesService(db, planOk);
    vi.spyOn(svc as never, 'platformRoleIds' as never).mockResolvedValue(new Set() as never);
    const list = await svc.list(TENANT_A);
    expect(h.rolePermCounts).toHaveBeenCalledTimes(1);
    expect(h.roleUserCounts).toHaveBeenCalledTimes(1);
    expect(h.rolePermIds).not.toHaveBeenCalled();
    expect(h.roleUserCount).not.toHaveBeenCalled();
    expect(list.find((r) => r.id === 1)).toMatchObject({ permissionCount: 12, userCount: 4 });
    expect(list.find((r) => r.id === 2)).toMatchObject({ permissionCount: 3, userCount: 0 });
  });

  it('a confined caller’s holder counts are scoped to its own organizations', async () => {
    h.roleList.mockResolvedValue([GLOBAL_ROLE]);
    const svc = new RolesService(db, planOk);
    vi.spyOn(svc as never, 'platformRoleIds' as never).mockResolvedValue(new Set() as never);
    await svc.list(TENANT_A);
    expect(h.roleUserCounts).toHaveBeenCalledWith([1], [10]);
  });

  it('an unconfined platform admin sees global holder counts', async () => {
    h.roleList.mockResolvedValue([GLOBAL_ROLE]);
    await new RolesService(db, planOk).list(PLATFORM);
    expect(h.roleUserCounts).toHaveBeenCalledWith([1], null);
  });

  it('refuses platform-only permissions on the shared TENANT_ADMIN role', async () => {
    mockImpact(1, 1);
    h.roleFindById.mockResolvedValue(TENANT_ADMIN);
    h.rolePermIds.mockResolvedValue([5]);
    h.permListByIds.mockResolvedValue([
      { id: 5, code: 'devices.view' },
      { id: 99, code: 'platform.analytics' },
    ]);
    const svc = new RolesService(db, planOk, audit as never);
    await expect(svc.setPermissions(7, [5, 99], PLATFORM)).rejects.toThrow(
      /platform-only permissions.*platform\.analytics/,
    );
    expect(h.roleSetPermissions).not.toHaveBeenCalled();
  });

  it('a change to a role held in >1 tenant needs confirmation (409 with impact)', async () => {
    mockImpact(3, 2);
    h.roleFindById.mockResolvedValue(TENANT_ADMIN);
    h.rolePermIds.mockResolvedValue([5, 6]);
    h.permListByIds.mockResolvedValue([
      { id: 5, code: 'devices.view' },
      { id: 6, code: 'users.view' },
    ]);
    const svc = new RolesService(db, planOk, audit as never);
    const err = await svc.setPermissions(7, [5], PLATFORM).catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({
      error: 'SHARED_ROLE_IMPACT',
      details: { users: 3, tenants: 2, removed: ['users.view'], added: [] },
    });
    expect(h.roleSetPermissions).not.toHaveBeenCalled();
  });

  it('with confirmation it saves and writes an explicit audit entry', async () => {
    mockImpact(3, 2);
    h.roleFindById.mockResolvedValue(TENANT_ADMIN);
    h.rolePermIds.mockResolvedValue([5, 6]);
    h.permListByIds.mockResolvedValue([
      { id: 5, code: 'devices.view' },
      { id: 6, code: 'users.view' },
    ]);
    const svc = new RolesService(db, planOk, audit as never);
    await svc.setPermissions(7, [5], PLATFORM, { confirmSharedImpact: true });
    expect(h.roleSetPermissions).toHaveBeenCalledWith(7, [5]);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'SHARED_ROLE_PERMISSIONS_CHANGED',
        resourceId: '7',
        afterState: expect.objectContaining({ removed: ['users.view'], tenants: 2 }),
      }),
    );
  });

  it('a shared role held in a single tenant still needs confirmation', async () => {
    mockImpact(1, 1);
    h.roleFindById.mockResolvedValue(GLOBAL_ROLE);
    h.rolePermIds.mockResolvedValue([]);
    h.permListByIds.mockResolvedValue([{ id: 5, code: 'devices.view' }]);
    const svc = new RolesService(db, planOk, audit as never);
    const err = await svc.setPermissions(1, [5], PLATFORM).catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(h.roleSetPermissions).not.toHaveBeenCalled();
    await expect(
      svc.setPermissions(1, [5], PLATFORM, { confirmSharedImpact: true }),
    ).resolves.toBeTruthy();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SHARED_ROLE_PERMISSIONS_CHANGED' }),
    );
  });

  it('an unused shared role still needs confirmation (every workspace can assign it)', async () => {
    mockImpact(0, 0);
    h.roleFindById.mockResolvedValue(GLOBAL_ROLE);
    h.rolePermIds.mockResolvedValue([]);
    h.permListByIds.mockResolvedValue([{ id: 5, code: 'devices.view' }]);
    const err = await new RolesService(db, planOk).setPermissions(1, [5], PLATFORM).catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(String(err.message)).toMatch(/no one holds it yet/);
  });

  it('an unchanged permission set on a shared role is a no-op for the guard', async () => {
    mockImpact(5, 3);
    h.roleFindById.mockResolvedValue(TENANT_ADMIN);
    h.rolePermIds.mockResolvedValue([5]);
    h.permListByIds.mockResolvedValue([{ id: 5, code: 'devices.view' }]);
    const svc = new RolesService(db, planOk, audit as never);
    await expect(svc.setPermissions(7, [5], PLATFORM)).resolves.toBeTruthy();
    expect(audit.record).not.toHaveBeenCalled();
  });
});
