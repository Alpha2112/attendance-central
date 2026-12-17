/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenException } from '@nestjs/common';

/**
 * Binds a request to the tenant workspace in its host headers by setting
 * `workspaceTenantId` (scope is left unchanged, so platform-admin endpoints keep
 * working). A tenant host confines everyone to that tenant; the admin host
 * confines a platform admin to their own tenant; no workspace → untouched.
 */
const h = vi.hoisted(() => ({ dbQuery: vi.fn() }));
vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));

const { WorkspaceContextGuard, WORKSPACE_SWITCH_REQUIRED } =
  await import('../modules/auth/workspace-context.guard.js');
const { ANY_WORKSPACE_KEY } = await import('../modules/auth/decorators.js');

const db = { query: h.dbQuery } as any;

const ctxFor = (headers: Record<string, any>, user: any) =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ headers, user }) }),
    getHandler: () => () => undefined,
    getClass: () => class {},
  }) as any;

const TENANT_HOST = { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'tenant-test-tenant' };

const PLATFORM = () => ({ id: 1, scope: 'PLATFORM', tenantId: 3, organizationId: 1 });
const TENANT = (tid: number) => ({ id: 9, scope: 'TENANT', tenantId: tid, organizationId: 21 });

beforeEach(() => vi.clearAllMocks());

describe('WorkspaceContextGuard', () => {
  it('no-ops without a workspace kind (localhost / auth / landing)', async () => {
    const user = PLATFORM();
    expect(await new WorkspaceContextGuard(db).canActivate(ctxFor({}, user))).toBe(true);
    expect(user.scope).toBe('PLATFORM');
    expect(user.workspaceTenantId).toBeUndefined();
    expect(h.dbQuery).not.toHaveBeenCalled();
  });

  it('admin host confines a PLATFORM admin to their own tenant (scope unchanged)', async () => {
    const user = PLATFORM();
    await new WorkspaceContextGuard(db).canActivate(ctxFor({ 'x-workspace-kind': 'admin' }, user));
    expect(user.scope).toBe('PLATFORM'); // platform endpoints still authorize
    expect(user.workspaceTenantId).toBe(3); // operational pages scope to home tenant
  });

  it('tenant host confines a PLATFORM admin to that tenant + its org', async () => {
    h.dbQuery.mockResolvedValue([{ id: 11, org_id: 21 }]);
    // Opened through the switcher → the session is bound to this workspace.
    const user = { ...PLATFORM(), sessionWorkspace: 'tenant:tenant-test-tenant' };
    await new WorkspaceContextGuard(db).canActivate(
      ctxFor({ 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'tenant-test-tenant' }, user),
    );
    expect(user.scope).toBe('PLATFORM');
    expect(user.workspaceTenantId).toBe(11);
    expect(user.organizationId).toBe(21); // new records land in the workspace org
  });

  it('allows a TENANT user inside their own workspace', async () => {
    h.dbQuery.mockResolvedValue([{ id: 11, org_id: 21 }]);
    const user = TENANT(11);
    expect(
      await new WorkspaceContextGuard(db).canActivate(
        ctxFor({ 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'acme' }, user),
      ),
    ).toBe(true);
    expect(user.workspaceTenantId).toBe(11);
  });

  it('denies a TENANT user on another tenant workspace', async () => {
    h.dbQuery.mockResolvedValue([{ id: 11, org_id: 21 }]);
    await expect(
      new WorkspaceContextGuard(db).canActivate(
        ctxFor({ 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'acme' }, TENANT(99)),
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('denies a PLATFORM admin whose session was not opened for this workspace (password sign-in on the tenant host)', async () => {
    h.dbQuery.mockResolvedValue([{ id: 11, org_id: 21 }]);
    for (const sessionWorkspace of [undefined, null, 'admin', 'tenant:other']) {
      const user: any = { ...PLATFORM(), sessionWorkspace };
      const err = await new WorkspaceContextGuard(db)
        .canActivate(ctxFor(TENANT_HOST, user))
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toMatchObject({
        error: WORKSPACE_SWITCH_REQUIRED,
      });
      expect(user.workspaceTenantId).toBeUndefined(); // never confined into it
    }
  });

  it('a subdomain-prefix claim does not match another workspace', async () => {
    h.dbQuery.mockResolvedValue([{ id: 11, org_id: 21 }]);
    const user: any = { ...PLATFORM(), sessionWorkspace: 'tenant:tenant-test' };
    await expect(
      new WorkspaceContextGuard(db).canActivate(ctxFor(TENANT_HOST, user)),
    ).rejects.toThrow(ForbiddenException);
  });

  it('lets an unbound PLATFORM session reach @AnyWorkspace routes (handoff / logout) to leave', async () => {
    h.dbQuery.mockResolvedValue([{ id: 11, org_id: 21 }]);
    const reflector = { getAllAndOverride: vi.fn().mockReturnValue(true) } as any;
    const user: any = { ...PLATFORM(), sessionWorkspace: null };
    expect(
      await new WorkspaceContextGuard(db, reflector).canActivate(ctxFor(TENANT_HOST, user)),
    ).toBe(true);
    expect(reflector.getAllAndOverride).toHaveBeenCalledWith(ANY_WORKSPACE_KEY, expect.any(Array));
  });

  it('a TENANT user is unaffected by the session claim (own workspace still allowed)', async () => {
    h.dbQuery.mockResolvedValue([{ id: 11, org_id: 21 }]);
    const user: any = { ...TENANT(11), sessionWorkspace: null };
    expect(await new WorkspaceContextGuard(db).canActivate(ctxFor(TENANT_HOST, user))).toBe(true);
    expect(user.workspaceTenantId).toBe(11);
  });

  it('the admin host does not require a claim from a PLATFORM admin', async () => {
    const user: any = { ...PLATFORM(), sessionWorkspace: null };
    expect(
      await new WorkspaceContextGuard(db).canActivate(
        ctxFor({ 'x-workspace-kind': 'admin' }, user),
      ),
    ).toBe(true);
    expect(user.workspaceTenantId).toBe(3);
  });

  it('production: a PLATFORM admin with no verified workspace is confined to its own tenant', async () => {
    const user: any = PLATFORM();
    const prod = { NODE_ENV: 'production' } as any;
    expect(await new WorkspaceContextGuard(db, undefined, prod).canActivate(ctxFor({}, user))).toBe(
      true,
    );
    expect(user.workspaceTenantId).toBe(3);
    // Development keeps the whole-platform localhost view.
    const dev: any = PLATFORM();
    await new WorkspaceContextGuard(db, undefined, { NODE_ENV: 'development' } as any).canActivate(
      ctxFor({}, dev),
    );
    expect(dev.workspaceTenantId).toBeUndefined();
    // A tenant user is untouched either way.
    const t: any = TENANT(11);
    await new WorkspaceContextGuard(db, undefined, prod).canActivate(ctxFor({}, t));
    expect(t.workspaceTenantId).toBeUndefined();
  });

  it('no-ops for an unknown workspace subdomain', async () => {
    h.dbQuery.mockResolvedValue([]);
    const user = PLATFORM();
    expect(
      await new WorkspaceContextGuard(db).canActivate(
        ctxFor({ 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'nope' }, user),
      ),
    ).toBe(true);
    expect(user.workspaceTenantId).toBeUndefined();
  });
});
