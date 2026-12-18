/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException, BadRequestException } from '@nestjs/common';

/**
 * Tenant isolation for Users (SaaS Phase 1). Users carry no tenant_id column, so
 * membership is resolved through the user's organization â†’ organizations.tenant_id.
 *  - list is confined to the caller tenant's organizations;
 *  - read / mutate of a user in another tenant is 404 (getOne/resetPassword/remove);
 *  - a confined caller may only assign global/system roles or its OWN tenant's
 *    org roles â€” never a foreign tenant's custom role;
 *  - an unconfined platform admin is unrestricted.
 */

const h = vi.hoisted(() => ({
  dbQuery: vi.fn(),
  userFindById: vi.fn(),
  userFindByEmail: vi.fn(),
  userCreate: vi.fn(),
  userUpdate: vi.fn(),
  userDelete: vi.fn(),
  userList: vi.fn(),
  userListByTenant: vi.fn(),
  userGetRolesForUsers: vi.fn(),
  userGetRoles: vi.fn(),
  userSetRoles: vi.fn(),
  roleFindById: vi.fn(),
}));

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  bindToConnection: (conn: unknown) => conn,
  UserRepository: class {
    constructor(_d: unknown) {}
    findById = h.userFindById;
    findByEmail = h.userFindByEmail;
    create = h.userCreate;
    update = h.userUpdate;
    delete = h.userDelete;
    list = h.userList;
    listByTenant = h.userListByTenant;
    getRolesForUsers = h.userGetRolesForUsers;
    getRoles = h.userGetRoles;
    setRoles = h.userSetRoles;
  },
  RoleRepository: class {
    constructor(_d: unknown) {}
    findById = h.roleFindById;
  },
  hashPassword: () => Promise.resolve('hash'),
  runInTransaction: (_db: unknown, op: (c: unknown) => unknown) =>
    op({ query: () => Promise.resolve() }),
}));

const { UsersService } = await import('../modules/users/users.service.js');

const entitlements = {
  assertCanAddUser: vi.fn().mockResolvedValue(undefined),
  userAddViolation: vi.fn().mockResolvedValue(null),
  activeViolation: vi.fn().mockResolvedValue(null),
} as any;
const db = { query: h.dbQuery } as any;
const svc = () => new UsersService(db, entitlements);

const TENANT = { userId: 9, scope: 'TENANT', tenantId: 11, organizationId: 21 } as any;
const PLATFORM = { userId: 1, scope: 'PLATFORM', tenantId: 3, organizationId: 1 } as any;
const PLATFORM_CONFINED = { ...PLATFORM, workspaceTenantId: 11, organizationId: 21 } as any;

beforeEach(() => {
  vi.clearAllMocks();
  // Tenant 11 owns organization 21 (used by tenantOrgIds / assertInTenant).
  h.dbQuery.mockImplementation(async (sql: string) =>
    /FROM organizations WHERE tenant_id/i.test(sql) ? [{ id: 21 }] : [],
  );
  h.userGetRoles.mockResolvedValue([]);
  h.userGetRolesForUsers.mockImplementation(
    async (ids: number[]) => new Map(ids.map((id) => [id, [{ id: 5, code: 'R', name: 'R' + id }]])),
  );
  h.userSetRoles.mockResolvedValue(undefined);
  h.userUpdate.mockResolvedValue(undefined);
  h.userDelete.mockResolvedValue(undefined);
});

describe('UsersService â€” cross-tenant access is 404', () => {
  it('getOne of a user in another tenant is 404', async () => {
    h.userFindById.mockResolvedValue({ id: 7, organization_id: 99 }); // foreign org
    await expect(svc().getOne(7, TENANT)).rejects.toThrow(NotFoundException);
  });

  it('resetPassword of a foreign user is 404 and never updates', async () => {
    h.userFindById.mockResolvedValue({ id: 7, organization_id: 99 });
    await expect(svc().resetPassword(7, 'Password#123', TENANT)).rejects.toThrow(NotFoundException);
    expect(h.userUpdate).not.toHaveBeenCalled();
  });

  it('remove of a foreign user is 404 and never deletes', async () => {
    h.userFindById.mockResolvedValue({ id: 7, organization_id: 99 });
    await expect(svc().remove(7, 9, TENANT)).rejects.toThrow(NotFoundException);
    expect(h.userDelete).not.toHaveBeenCalled();
  });

  it('a tenant reads its own user', async () => {
    h.userFindById.mockResolvedValue({ id: 7, organization_id: 21 });
    await expect(svc().getOne(7, TENANT)).resolves.toMatchObject({ id: 7 });
  });
});

describe('UsersService â€” list scoping', () => {
  it('returns only users in the caller tenantâ€™s organizations', async () => {
    // Scoped in SQL; a stray foreign row is still dropped by the in-memory guard.
    h.userListByTenant.mockResolvedValue([
      { id: 1, organization_id: 21 }, // in tenant
      { id: 2, organization_id: 99 }, // other tenant
    ]);
    const out = await svc().list(TENANT);
    expect(out.map((u) => u.id)).toEqual([1]);
    expect(h.userListByTenant).toHaveBeenCalledWith(11);
    expect(h.userList).not.toHaveBeenCalled();
  });

  it('a platform admin inside a workspace lists only that workspace (SQL-scoped)', async () => {
    h.userListByTenant.mockResolvedValue([{ id: 1, organization_id: 21 }]);
    const out = await svc().list(PLATFORM_CONFINED);
    expect(out.map((u) => u.id)).toEqual([1]);
    expect(h.userListByTenant).toHaveBeenCalledWith(11);
    expect(h.userList).not.toHaveBeenCalled();
  });

  it('loads roles for the whole page in one batched call (no per-user N+1)', async () => {
    h.userListByTenant.mockResolvedValue([
      { id: 1, organization_id: 21 },
      { id: 3, organization_id: 21 },
    ]);
    const out = await svc().list(TENANT);
    expect(h.userGetRolesForUsers).toHaveBeenCalledTimes(1);
    expect(h.userGetRolesForUsers).toHaveBeenCalledWith([1, 3]);
    expect(h.userGetRoles).not.toHaveBeenCalled();
    expect(out.map((u) => u.roles.map((r) => r.name))).toEqual([['R1'], ['R3']]);
  });

  it('returns all users for an unconfined platform admin', async () => {
    h.userList.mockResolvedValue([
      { id: 1, organization_id: 21 },
      { id: 2, organization_id: 99 },
    ]);
    const out = await svc().list(PLATFORM);
    expect(out.map((u) => u.id)).toEqual([1, 2]);
    expect(h.userListByTenant).not.toHaveBeenCalled();
  });
});

describe('UsersService â€” role-assignment tenant visibility', () => {
  beforeEach(() => {
    h.userFindById.mockResolvedValue({ id: 123, organization_id: 21 }); // owned user
  });

  it('rejects assigning a role owned by another tenant (indistinguishable from missing)', async () => {
    h.roleFindById.mockResolvedValue({ id: 50, organization_id: 99 }); // foreign org role
    await expect(svc().assignRoles(123, [50], TENANT)).rejects.toThrow(BadRequestException);
    expect(h.userSetRoles).not.toHaveBeenCalled();
  });

  it('allows a global/system role (organization_id null)', async () => {
    h.roleFindById.mockResolvedValue({ id: 3, organization_id: null });
    await svc().assignRoles(123, [3], TENANT);
    expect(h.userSetRoles).toHaveBeenCalledWith(123, [3]);
  });

  it('allows a role owned by the callerâ€™s own organization', async () => {
    h.roleFindById.mockResolvedValue({ id: 5, organization_id: 21 });
    await svc().assignRoles(123, [5], TENANT);
    expect(h.userSetRoles).toHaveBeenCalledWith(123, [5]);
  });

  it('confines a platform admin acting inside a workspace to that workspaceâ€™s roles', async () => {
    h.roleFindById.mockResolvedValue({ id: 50, organization_id: 99 }); // foreign org
    await expect(svc().assignRoles(123, [50], PLATFORM_CONFINED)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('does not restrict an unconfined platform admin', async () => {
    h.roleFindById.mockResolvedValue({ id: 50, organization_id: 99 });
    await svc().assignRoles(123, [50], PLATFORM);
    expect(h.userSetRoles).toHaveBeenCalledWith(123, [50]);
  });
});
