/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';

/**
 * Subscription enforcement on user writes (/users page):
 *  - create respects the user cap under a per-tenant lock (parallel creates
 *    can't overshoot it);
 *  - expired subscription blocks create / edit / activate / assign roles, but
 *    access-REMOVAL (deactivate, reset password, delete) stays allowed;
 *  - a platform admin confined to a workspace is allowed but audited;
 *  - unconfined platform / grandfathered calls are untouched.
 * Repos, DB and entitlements are in-memory fakes — the concern is the service.
 */

interface U {
  id: number;
  organization_id: number;
  status: string;
}

const h = vi.hoisted(() => {
  const store: { users: U[]; nextId: number } = { users: [], nextId: 1 };
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  let chain: Promise<void> = Promise.resolve();
  const lockQueries: unknown[][] = [];
  const repoClients: unknown[] = [];
  return {
    store,
    tick,
    lockQueries,
    repoClients,
    runInTransaction: vi.fn(async (_db: unknown, op: (conn: any) => unknown) => {
      let release!: () => void;
      const prev = chain;
      chain = new Promise<void>((r) => (release = r));
      await prev;
      try {
        return await op({
          __tx: true,
          query: async (...a: unknown[]) => {
            lockQueries.push(a);
          },
        });
      } finally {
        release();
      }
    }),
    userCreate: vi.fn(async (d: any) => {
      await tick();
      const id = store.nextId++;
      store.users.push({ id, organization_id: d.organizationId, status: d.status });
      return id;
    }),
    userUpdate: vi.fn(async (id: number, d: any) => {
      const u = store.users.find((x) => x.id === id);
      if (u && d.status) u.status = d.status;
    }),
    userDelete: vi.fn(async (id: number) => {
      store.users = store.users.filter((x) => x.id !== id);
    }),
    setRoles: vi.fn(async () => undefined),
  };
});

vi.mock('@attendance/database', () => ({
  DatabaseClient: class {},
  runInTransaction: h.runInTransaction,
  bindToConnection: (conn: unknown) => conn,
  hashPassword: () => Promise.resolve('hash'),
  UserRepository: class {
    constructor(private readonly client?: unknown) {}
    findById = async (id: number) => h.store.users.find((u) => u.id === id) ?? null;
    findByEmail = async () => null;
    create = (d: any) => {
      h.repoClients.push(this.client);
      return h.userCreate(d);
    };
    update = h.userUpdate;
    delete = h.userDelete;
    list = async () => h.store.users;
    listByTenant = async () => h.store.users;
    getRolesForUsers = async (ids: number[]) => new Map(ids.map((id) => [id, []]));
    getRoles = async () => [];
    setRoles = (id: number, roles: number[]) => {
      h.repoClients.push(this.client);
      return h.setRoles(id, roles);
    };
  },
  RoleRepository: class {
    findById = async (id: number) => (id === 404 ? null : { id, organization_id: null });
  },
}));

const { UsersService } = await import('../modules/users/users.service.js');
const { SUBSCRIPTION_OVERRIDE_ACTION } = await import('../modules/entitlements/override-audit.js');

const plan = { hasSubscription: true, active: true, maxUsers: 2 as number | null };
const expired = () =>
  plan.hasSubscription && !plan.active
    ? { message: 'expired', error: 'SUBSCRIPTION_EXPIRED', planCode: 'FREE' }
    : null;

const entitlements = {
  activeViolation: vi.fn(async () => expired()),
  userAddViolation: vi.fn(async () => {
    if (!plan.hasSubscription) return null;
    const e = expired();
    if (e) return e;
    await h.tick(); // the count query — a yield point a race would exploit
    const used = h.store.users.filter((u) => u.organization_id === 21).length;
    if (plan.maxUsers != null && used >= plan.maxUsers) {
      return {
        message: 'limit',
        error: 'USER_LIMIT_REACHED',
        details: { resource: 'users', used, limit: plan.maxUsers },
        planCode: 'FREE',
      };
    }
    return null;
  }),
};

// Tenant 11 owns organization 21; the role-ceiling probe finds nothing offending.
const db = {
  query: vi.fn(async (sql: string) =>
    /FROM organizations WHERE tenant_id/i.test(sql) ? [{ id: 21 }] : [],
  ),
} as any;
const audit = { record: vi.fn() };
const svc = () => new UsersService(db, entitlements as any, audit as any);

const TENANT = { userId: 900, scope: 'TENANT', tenantId: 11, organizationId: 21 } as any;
const ADMIN_IN_WS = {
  userId: 1,
  scope: 'PLATFORM',
  tenantId: 3,
  organizationId: 21,
  workspaceTenantId: 11,
} as any;
const ADMIN_UNCONFINED = { userId: 1, scope: 'PLATFORM', tenantId: 3, organizationId: 1 } as any;

const newUser = () => ({
  email: `u${Math.random().toString(36).slice(2)}@x.io`,
  fullName: 'New User',
  password: 'Password#123',
  roleIds: [],
});
const seed = (status = 'ACTIVE'): U => {
  const u = { id: h.store.nextId++, organization_id: 21, status };
  h.store.users.push(u);
  return u;
};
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
  h.store.users = [];
  h.store.nextId = 1;
  h.lockQueries.length = 0;
  h.repoClients.length = 0;
  Object.assign(plan, { hasSubscription: true, active: true, maxUsers: 2 });
});

describe('create', () => {
  it('creates within plan, under the per-tenant lock', async () => {
    expect(await code(svc().create(newUser(), TENANT))).toBe('OK');
    expect(h.lockQueries[0]![0]).toMatch(/FROM tenants WHERE id = \? FOR UPDATE/);
    expect(h.lockQueries[0]![1]).toEqual([11]);
  });

  it('blocks at the user cap', async () => {
    seed();
    seed();
    expect(await code(svc().create(newUser(), TENANT))).toBe('USER_LIMIT_REACHED');
    expect(h.userCreate).not.toHaveBeenCalled();
  });

  it('parallel creates cannot overshoot the cap (lock serialises count→insert)', async () => {
    plan.maxUsers = 1;
    const results = await Promise.all([
      code(svc().create(newUser(), TENANT)),
      code(svc().create(newUser(), TENANT)),
      code(svc().create(newUser(), TENANT)),
    ]);
    expect(results.filter((r) => r === 'OK')).toHaveLength(1);
    expect(results.filter((r) => r === 'USER_LIMIT_REACHED')).toHaveLength(2);
    expect(h.store.users).toHaveLength(1);
  });

  it('seat check, insert and role assignment all run on the locked transaction connection', async () => {
    expect(await code(svc().create({ ...newUser(), roleIds: [5] }, TENANT))).toBe('OK');
    const isTx = (c: unknown) => (c as { __tx?: boolean } | undefined)?.__tx === true;
    expect(isTx((entitlements.userAddViolation.mock.calls[0] as unknown[])[1])).toBe(true);
    expect(h.repoClients).toHaveLength(2); // create + setRoles
    expect(h.repoClients.every(isTx)).toBe(true);
    expect(h.setRoles).toHaveBeenCalledWith(1, [5]);
  });

  it('an invalid role is rejected before anything is inserted', async () => {
    await expect(svc().create({ ...newUser(), roleIds: [404] }, TENANT)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(h.userCreate).not.toHaveBeenCalled();
    expect(h.runInTransaction).not.toHaveBeenCalled();
  });

  it('a concurrent duplicate email (unique-index ER_DUP_ENTRY) becomes a clean 400, not a 500', async () => {
    h.userCreate.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }));
    const p = svc().create({ ...newUser(), email: 'race@x.io' }, TENANT);
    await expect(p).rejects.toBeInstanceOf(BadRequestException);
    await expect(p).rejects.toThrow(/race@x\.io" already exists/);
  });

  it('other insert errors are not masked as duplicates', async () => {
    h.userCreate.mockRejectedValueOnce(new Error('boom'));
    await expect(svc().create(newUser(), TENANT)).rejects.toThrow('boom');
  });

  it('grandfathered tenant (no subscription) is not limited', async () => {
    plan.hasSubscription = false;
    seed();
    seed();
    expect(await code(svc().create(newUser(), TENANT))).toBe('OK');
  });
});

describe('expired subscription', () => {
  beforeEach(() => {
    plan.active = false;
  });

  it('blocks create, edit, activate and assign roles', async () => {
    const u = seed('INACTIVE');
    expect(await code(svc().create(newUser(), TENANT))).toBe('SUBSCRIPTION_EXPIRED');
    expect(await code(svc().update(u.id, { fullName: 'X' }, TENANT))).toBe('SUBSCRIPTION_EXPIRED');
    expect(await code(svc().setStatus(u.id, true, 900, TENANT))).toBe('SUBSCRIPTION_EXPIRED');
    expect(await code(svc().assignRoles(u.id, [5], TENANT))).toBe('SUBSCRIPTION_EXPIRED');
    expect(h.userUpdate).not.toHaveBeenCalled();
    expect(h.setRoles).not.toHaveBeenCalled();
  });

  it('allows access removal: deactivate, reset password, delete', async () => {
    const a = seed();
    const b = seed();
    expect(await code(svc().setStatus(a.id, false, 900, TENANT))).toBe('OK');
    expect(a.status).toBe('INACTIVE');
    expect(await code(svc().resetPassword(a.id, 'NewPassword#1', TENANT))).toBe('OK');
    expect(await code(svc().remove(b.id, 900, TENANT))).toBe('OK');
    expect(h.store.users.map((u) => u.id)).toEqual([a.id]);
    expect(entitlements.activeViolation).not.toHaveBeenCalled();
  });
});

describe('platform admin', () => {
  it('in a workspace: allowed past the cap, audited as SUBSCRIPTION_OVERRIDE', async () => {
    seed();
    seed();
    expect(await code(svc().create(newUser(), ADMIN_IN_WS))).toBe('OK');
    expect(audit.record).toHaveBeenCalledTimes(1);
    const entry = audit.record.mock.calls[0]![0];
    expect(entry).toMatchObject({
      action: SUBSCRIPTION_OVERRIDE_ACTION,
      tenantId: 11,
      actorId: '1',
      resourceType: 'limit',
      resourceId: 'users.create',
    });
    expect(entry.afterState).toMatchObject({ reason: 'USER_LIMIT_REACHED', used: 2, limit: 2 });
  });

  it('in a workspace on an expired plan: edit allowed + audited', async () => {
    plan.active = false;
    const u = seed();
    expect(await code(svc().update(u.id, { fullName: 'X' }, ADMIN_IN_WS))).toBe('OK');
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record.mock.calls[0]![0].resourceId).toBe('users.update');
  });

  it('in a workspace within plan: no audit row', async () => {
    expect(await code(svc().create(newUser(), ADMIN_IN_WS))).toBe('OK');
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('unconfined (no workspace): no checks, no lock, no audit', async () => {
    seed();
    seed();
    expect(await code(svc().create(newUser(), ADMIN_UNCONFINED))).toBe('OK');
    expect(entitlements.userAddViolation).not.toHaveBeenCalled();
    expect(h.runInTransaction).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});
