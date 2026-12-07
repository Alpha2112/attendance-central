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

const { WorkspaceContextGuard } = await import('../modules/auth/workspace-context.guard.js');

const db = { query: h.dbQuery } as any;

const ctxFor = (headers: Record<string, any>, user: any) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ headers, user }) }) }) as any;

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
    const user = PLATFORM();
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
