/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenException } from '@nestjs/common';

/**
 * A tenant-confined caller cannot assign a role that exceeds TENANT_ADMIN (e.g.
 * SUPER_ADMIN / ADMIN) â€” so a tenant can never mint a platform/super-admin user.
 * An unconfined platform caller is unrestricted.
 */
const h = vi.hoisted(() => ({ dbQuery: vi.fn() }));
vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  bindToConnection: (conn: unknown) => conn,
  UserRepository: class {
    constructor(_db: unknown) {}
    findByEmail() {
      return Promise.resolve(null);
    }
    create() {
      return Promise.resolve(123);
    }
    findById() {
      return Promise.resolve({ id: 123, organization_id: 21 });
    }
    getRoles() {
      return Promise.resolve([]);
    }
    setRoles() {
      return Promise.resolve();
    }
  },
  RoleRepository: class {
    constructor(_db: unknown) {}
    findById() {
      return Promise.resolve({ id: 1 });
    }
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
// A platform admin confined to a workspace for operational data (admin/tenant host).
const PLATFORM_CONFINED = { ...PLATFORM, workspaceTenantId: 11, organizationId: 21 } as any;

beforeEach(() => vi.clearAllMocks());

describe('UsersService role-assignment guard', () => {
  it('blocks a tenant caller from assigning a platform role (SUPER_ADMIN)', async () => {
    // The "roles exceeding TENANT_ADMIN" probe returns a platform role.
    h.dbQuery.mockImplementation((sql: string) => {
      if (/NOT IN/.test(sql) && /TENANT_ADMIN/.test(sql))
        return Promise.resolve([{ id: 1, name: 'Super Admin', code: 'SUPER_ADMIN' }]);
      return Promise.resolve([]);
    });
    await expect(
      svc().create(
        { email: 'x@y.io', fullName: 'X', password: 'Password#123', roleIds: [1] },
        TENANT,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows a tenant caller to assign a tenant-level role', async () => {
    h.dbQuery.mockImplementation((sql: string) => {
      if (/NOT IN/.test(sql) && /TENANT_ADMIN/.test(sql)) return Promise.resolve([]); // allowed
      if (/FROM organizations WHERE tenant_id/i.test(sql)) return Promise.resolve([{ id: 21 }]);
      return Promise.resolve([]);
    });
    const out = await svc().create(
      { email: 'x@y.io', fullName: 'X', password: 'Password#123', roleIds: [5] },
      TENANT,
    );
    expect(out).toBeTruthy();
  });

  it('lets a platform admin assign SUPER_ADMIN + TENANT_ADMIN even while workspace-confined', async () => {
    // Confined only affects operational data, not a platform admin's role powers.
    h.dbQuery.mockImplementation((sql: string) => {
      if (/FROM organizations WHERE tenant_id/i.test(sql)) return Promise.resolve([{ id: 21 }]);
      return Promise.resolve([]);
    });
    const out = await svc().create(
      { email: 'p@y.io', fullName: 'P', password: 'Password#123', roleIds: [1, 2] },
      PLATFORM_CONFINED,
    );
    expect(out).toBeTruthy();
    // The restriction probe must NOT run for a platform admin.
    expect(
      h.dbQuery.mock.calls.some(
        (c) => /NOT IN/.test(String(c[0])) && /TENANT_ADMIN/.test(String(c[0])),
      ),
    ).toBe(false);
  });

  it('does not restrict an unconfined platform caller', async () => {
    h.dbQuery.mockResolvedValue([]); // guard is skipped for all-scope anyway
    const out = await svc().create(
      { email: 'z@y.io', fullName: 'Z', password: 'Password#123', roleIds: [1] },
      PLATFORM,
    );
    expect(out).toBeTruthy();
    // The platform-role probe must NOT run for an unconfined caller.
    expect(
      h.dbQuery.mock.calls.some(
        (c) => /NOT IN/.test(String(c[0])) && /TENANT_ADMIN/.test(String(c[0])),
      ),
    ).toBe(false);
  });
});
