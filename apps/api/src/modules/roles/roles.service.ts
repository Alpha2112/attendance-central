import {
  Injectable,
  Inject,
  Optional,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import {
  DatabaseClient,
  RoleRepository,
  PermissionRepository,
  PLATFORM_ONLY_PERMISSION_CODES,
  type RoleEntity,
  type PermissionEntity,
} from '@attendance/database';
import { type TenantContext } from '../auth/auth.types.js';
import { activeTenantScope } from '../auth/tenant-scope.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { enforceTenantActive } from '../entitlements/feature-enforcement.js';
import { AuditService } from '../audit/audit.service.js';
import { tenantAdminRoleMatch } from './tenant-admin-role.js';

export interface RoleView {
  id: number;
  code: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissionCount: number;
  userCount: number;
  createdAt: string;
  /** Whether THIS caller may edit/delete it (own tenant role, or platform scope). */
  editable: boolean;
}

export interface RoleDetail extends RoleView {
  permissionIds: number[];
}

export interface PermissionView {
  id: number;
  code: string;
  name: string;
  description: string;
  module: string;
  page: string;
  action: string;
}

interface SharedRoleChange {
  added: string[];
  removed: string[];
  users: number;
  tenants: number;
}

const CODE_RE = /^[A-Za-z0-9_-]+$/;
const SUPER_ADMIN_CODE = 'SUPER_ADMIN';

@Injectable()
export class RolesService {
  private readonly roles: RoleRepository;
  private readonly permissions: PermissionRepository;

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService,
  ) {
    this.roles = new RoleRepository(this.db);
    this.permissions = new PermissionRepository(this.db);
  }

  public async listPermissions(tenant?: TenantContext): Promise<PermissionView[]> {
    const rows = await this.permissions.list();
    // A true tenant user only sees tenant-level permissions in the catalog, so the
    // role editor can't even offer platform permissions. Platform admins see all.
    if (tenant && tenant.scope === 'TENANT') {
      const allowed = await this.tenantAllowedPermissionCodes();
      return rows.filter((p) => allowed.has(String(p.code))).map((p) => this.toPermView(p));
    }
    return rows.map((p) => this.toPermView(p));
  }

  public async list(tenant?: TenantContext): Promise<RoleView[]> {
    const rows = await this.roles.list();
    const orgIds = await this.tenantOrgIds(tenant);
    let visible = rows.filter((r) => this.roleVisible(r, orgIds));
    // A true tenant user never sees platform roles (SUPER_ADMIN / ADMIN). A
    // platform admin keeps seeing/assigning them even while viewing a workspace.
    if (tenant?.scope === 'TENANT') {
      const platform = await this.platformRoleIds();
      visible = visible.filter((r) => !platform.has(Number(r.id)));
    }
    return this.toViews(visible, orgIds);
  }

  /** Role ids that grant any permission beyond TENANT_ADMIN (platform-only roles). */
  private async platformRoleIds(): Promise<Set<number>> {
    const rows = (await this.db.query(
      `SELECT DISTINCT r.id FROM roles r
         JOIN role_permissions rp ON rp.role_id = r.id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.code NOT IN (
          SELECT p2.code FROM roles tr
            JOIN role_permissions rp2 ON rp2.role_id = tr.id
            JOIN permissions p2 ON p2.id = rp2.permission_id
          WHERE ${tenantAdminRoleMatch('tr')}
        )`,
    )) as Array<{ id: number }>;
    return new Set(rows.map((r) => Number(r.id)));
  }

  public async getOne(id: number, tenant?: TenantContext): Promise<RoleDetail> {
    const role = await this.roles.findById(id);
    if (!role) throw new NotFoundException(`Role ${id} not found`);
    const orgIds = await this.tenantOrgIds(tenant);
    if (!this.roleVisible(role, orgIds)) throw new NotFoundException(`Role ${id} not found`);
    if (tenant?.scope === 'TENANT' && (await this.platformRoleIds()).has(Number(id))) {
      throw new NotFoundException(`Role ${id} not found`);
    }
    const [view] = await this.toViews([role], orgIds);
    const permissionIds = await this.roles.getPermissionIds(id);
    return { ...(view as RoleView), permissionIds };
  }

  public async create(
    dto: {
      code?: string;
      name?: string;
      description?: string | null;
      permissionIds?: number[];
    },
    tenant?: TenantContext,
  ): Promise<RoleDetail> {
    const code = this.requireCode(dto.code);
    const name = this.requireName(dto.name);
    // Expired plan: creating roles is a write (blocked; platform override audited).
    await enforceTenantActive({
      entitlements: this.entitlements,
      audit: this.audit,
      tenant,
      action: 'roles.create',
    });
    if (await this.roles.findByCode(code)) {
      // Codes are unique platform-wide (the TENANT_ADMIN checks rely on it), so
      // don't confirm that ANOTHER tenant uses this code.
      throw new BadRequestException('That role code isn’t available — choose another.');
    }
    // Workspace-confined callers create roles owned by that workspace's org, so
    // the role is visible/editable only within that tenant. Platform (unconfined)
    // callers create global roles.
    const organizationId = tenant && !activeTenantScope(tenant).all ? tenant.organizationId : null;
    const id = await this.roles.create({
      code,
      name,
      description: dto.description ?? null,
      isSystem: false,
      organizationId,
    });
    await this.roles.setPermissions(
      id,
      await this.validPermissionIds(dto.permissionIds ?? [], tenant, {
        orgOwned: organizationId != null,
        currentIds: [],
      }),
    );
    return this.getOne(id, tenant);
  }

  public async update(
    id: number,
    dto: { name?: string; description?: string | null },
    tenant?: TenantContext,
  ): Promise<RoleDetail> {
    const role = await this.roles.findById(id);
    if (!role) throw new NotFoundException(`Role ${id} not found`);
    await this.assertRoleMutable(role, tenant);
    await enforceTenantActive({
      entitlements: this.entitlements,
      audit: this.audit,
      tenant,
      action: 'roles.update',
    });
    const patch: { name?: string; description?: string | null } = {};
    if (dto.name !== undefined) patch.name = this.requireName(dto.name);
    if (dto.description !== undefined) patch.description = dto.description;
    await this.roles.update(id, patch);
    return this.getOne(id, tenant);
  }

  public async setPermissions(
    id: number,
    permissionIds: number[],
    tenant?: TenantContext,
    opts: { confirmSharedImpact?: boolean } = {},
  ): Promise<RoleDetail> {
    const role = await this.roles.findById(id);
    if (!role) throw new NotFoundException(`Role ${id} not found`);
    await this.assertRoleMutable(role, tenant);
    if (role.code === SUPER_ADMIN_CODE) {
      throw new BadRequestException(
        'The Super Admin role always has every permission and cannot be narrowed.',
      );
    }
    const currentIds = await this.roles.getPermissionIds(id);
    const current = new Set(currentIds.map(Number));
    const adds = permissionIds.some((p) => !current.has(Number(p)));
    // Expired plan: only NARROWING (removing permissions) stays allowed — it
    // removes access. Any addition is a write and is blocked (override audited).
    if (adds) {
      await enforceTenantActive({
        entitlements: this.entitlements,
        audit: this.audit,
        tenant,
        action: 'roles.assign_permissions',
      });
    }
    const valid = await this.validPermissionIds(permissionIds, tenant, {
      orgOwned: role.organization_id != null,
      currentIds,
    });
    const shared =
      role.organization_id == null
        ? await this.guardSharedRoleChange(role, currentIds, valid, opts)
        : null;
    await this.roles.setPermissions(id, valid);
    if (shared) this.auditSharedRoleChange(role, shared, tenant);
    return this.getOne(id, tenant);
  }

  /**
   * Guard rails for a SHARED (global) role, whose permissions apply to every
   * workspace at once. Only platform scope reaches here (assertRoleMutable).
   *  - The TENANT_ADMIN system role can never gain a platform-only permission —
   *    it is the ceiling of what tenants may grant, so that would give every
   *    tenant admin platform powers.
   *  - Any actual change must be confirmed explicitly (409 SHARED_ROLE_IMPACT
   *    with the current reach otherwise) — a shared role is assignable by every
   *    workspace, so the reach is platform-wide even with few holders today.
   * Returns the diff + impact for the audit entry (null when nothing changes).
   */
  private async guardSharedRoleChange(
    role: RoleEntity,
    currentIds: number[],
    nextIds: number[],
    opts: { confirmSharedImpact?: boolean },
  ): Promise<SharedRoleChange | null> {
    const before = new Set(currentIds.map(Number));
    const after = new Set(nextIds.map(Number));
    const addedIds = [...after].filter((i) => !before.has(i));
    const removedIds = [...before].filter((i) => !after.has(i));
    if (addedIds.length === 0 && removedIds.length === 0) return null;

    const touched = await this.permissions.listByIds([...addedIds, ...removedIds]);
    const codeOf = new Map(touched.map((p) => [Number(p.id), String(p.code)]));
    const added = addedIds.map((i) => codeOf.get(i) ?? String(i));
    const removed = removedIds.map((i) => codeOf.get(i) ?? String(i));

    if (role.code === 'TENANT_ADMIN' && role.is_system === 1) {
      const platformOnly = added.filter((c) => PLATFORM_ONLY_PERMISSION_CODES.includes(c));
      if (platformOnly.length > 0) {
        throw new ForbiddenException(
          `Tenant Admin can't receive platform-only permissions (it would give every tenant admin platform powers): ${platformOnly.join(', ')}.`,
        );
      }
    }

    const impactRows = (await this.db.query(
      `SELECT COUNT(DISTINCT ur.user_id) AS users, COUNT(DISTINCT o.tenant_id) AS tenants
         FROM user_roles ur
         JOIN users u ON u.id = ur.user_id
         JOIN organizations o ON o.id = u.organization_id
        WHERE ur.role_id = ?`,
      [role.id],
    )) as Array<{ users: number; tenants: number }>;
    const impact = {
      users: Number(impactRows[0]?.users ?? 0),
      tenants: Number(impactRows[0]?.tenants ?? 0),
    };
    if (!opts.confirmSharedImpact) {
      // Every workspace can assign a shared role, so even one with no (or a
      // single tenant's) holders today changes access platform-wide.
      const reach =
        impact.users === 0
          ? 'no one holds it yet, but every workspace can assign it'
          : `it applies immediately to ${impact.users} user(s) in ${impact.tenants} workspace(s), and every workspace can assign it`;
      throw new ConflictException({
        message: `“${role.name}” is a shared role: ${reach}. Confirm to apply this change.`,
        error: 'SHARED_ROLE_IMPACT',
        details: { ...impact, added, removed },
      });
    }
    return { added, removed, ...impact };
  }

  /** Explicit audit entry for a shared-role permission change (diff + reach). */
  private auditSharedRoleChange(
    role: RoleEntity,
    change: SharedRoleChange,
    tenant?: TenantContext,
  ): void {
    this.audit?.record({
      tenantId: null,
      actorType: 'USER',
      actorId: String(tenant?.userId ?? 'unknown'),
      action: 'SHARED_ROLE_PERMISSIONS_CHANGED',
      module: 'Roles',
      resourceType: 'role',
      resourceId: String(role.id),
      description: `Shared role ${role.code}: +${change.added.length} / -${change.removed.length} permission(s), reaching ${change.users} user(s) in ${change.tenants} workspace(s).`,
      afterState: change,
      status: 'SUCCESS',
    });
  }

  public async remove(id: number, tenant?: TenantContext): Promise<{ success: true }> {
    const role = await this.roles.findById(id);
    if (!role) throw new NotFoundException(`Role ${id} not found`);
    await this.assertRoleMutable(role, tenant);
    if (role.is_system === 1) {
      throw new BadRequestException('System roles cannot be deleted.');
    }
    const userCount = await this.roles.userCount(id);
    if (userCount > 0) {
      throw new BadRequestException(
        `Cannot delete: ${userCount} user(s) still hold this role. Reassign them first.`,
      );
    }
    await this.roles.delete(id);
    return { success: true };
  }

  // ---------------- helpers ----------------

  /** Org ids owned by the caller's tenant, or null for platform (no restriction). */
  private async tenantOrgIds(tenant?: TenantContext): Promise<Set<number> | null> {
    if (!tenant) return null;
    const active = activeTenantScope(tenant);
    if (active.all) return null;
    if (active.tenantId == null) return new Set();
    const rows = (await this.db.query(`SELECT id FROM organizations WHERE tenant_id = ?`, [
      active.tenantId,
    ])) as Array<{ id: number }>;
    return new Set(rows.map((r) => Number(r.id)));
  }

  /**
   * Global/system roles (organization_id NULL) are shared across the platform —
   * visible to every tenant (needed for assignment). Tenant roles are visible
   * only within the owning tenant.
   */
  private roleVisible(role: RoleEntity, orgIds: Set<number> | null): boolean {
    if (orgIds === null) return true; // platform scope
    if (role.organization_id == null) return true; // shared global role
    return orgIds.has(Number(role.organization_id));
  }

  /**
   * A tenant may mutate only its own roles — never a shared/global role (those
   * are platform-managed) and never another tenant's role (404, not revealed).
   */
  private async assertRoleMutable(role: RoleEntity, tenant?: TenantContext): Promise<void> {
    if (!tenant || activeTenantScope(tenant).all) return;
    const orgIds = await this.tenantOrgIds(tenant);
    if (role.organization_id == null || !orgIds || !orgIds.has(Number(role.organization_id))) {
      throw new NotFoundException(`Role ${role.id} not found`);
    }
  }

  /**
   * Validates a role's new permission set:
   *  - every id exists;
   *  - a role OWNED by a workspace (organization_id set) — or any role written by
   *    a true tenant user — may only hold tenant-level permissions (TENANT_ADMIN's
   *    set), whoever edits it, so a workspace role can never carry platform power;
   *  - no escalation: a true tenant user may only ADD permissions they hold
   *    themselves (keeping/removing existing ones is always fine).
   * A platform admin editing a GLOBAL role is unrestricted.
   */
  private async validPermissionIds(
    ids: number[],
    tenant: TenantContext | undefined,
    target: { orgOwned: boolean; currentIds: number[] },
  ): Promise<number[]> {
    const unique = [...new Set(ids.map((i) => Number(i)).filter((i) => Number.isFinite(i)))];
    if (unique.length === 0) return [];
    const found = await this.permissions.listByIds(unique);
    const foundIds = new Set(found.map((p) => p.id));
    const missing = unique.filter((i) => !foundIds.has(i));
    if (missing.length > 0) {
      throw new BadRequestException(`Unknown permission id(s): ${missing.join(', ')}.`);
    }
    const tenantUser = tenant?.scope === 'TENANT';
    if (tenantUser || target.orgOwned) {
      const allowed = await this.tenantAllowedPermissionCodes();
      const forbidden = found.filter((p) => !allowed.has(String(p.code)));
      if (forbidden.length > 0) {
        const names = forbidden.map((p) => p.code).join(', ');
        throw new ForbiddenException(
          `A workspace role can only hold tenant-level permissions. Not permitted: ${names}.`,
        );
      }
    }
    if (tenantUser && tenant) {
      const current = new Set(target.currentIds.map(Number));
      const added = found.filter((p) => !current.has(Number(p.id)));
      if (added.length > 0) {
        const held = await this.callerPermissionCodes(tenant.userId);
        const notHeld = added.filter((p) => !held.has(String(p.code)));
        if (notHeld.length > 0) {
          const names = notHeld.map((p) => p.code).join(', ');
          throw new ForbiddenException(
            `You can only grant permissions you hold yourself. Not permitted: ${names}.`,
          );
        }
      }
    }
    return unique;
  }

  /** Permission codes the acting user currently holds (live, via their roles). */
  private async callerPermissionCodes(userId: number): Promise<Set<string>> {
    const rows = (await this.db.query(
      `SELECT DISTINCT p.code FROM user_roles ur
         JOIN role_permissions rp ON rp.role_id = ur.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE ur.user_id = ?`,
      [userId],
    )) as Array<{ code: string }>;
    return new Set(rows.map((r) => String(r.code)));
  }

  /** The permission codes a tenant may grant — exactly TENANT_ADMIN's set. */
  private async tenantAllowedPermissionCodes(): Promise<Set<string>> {
    const rows = (await this.db.query(
      `SELECT p.code FROM roles r
         JOIN role_permissions rp ON rp.role_id = r.id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE ${tenantAdminRoleMatch('r')}`,
    )) as Array<{ code: string }>;
    return new Set(rows.map((r) => String(r.code)));
  }

  /**
   * Views for many roles with TWO count queries in total (not two per role).
   * A confined caller's holder counts only include its own tenant's users, so a
   * shared role never reveals how many users other tenants have on it.
   */
  private async toViews(roles: RoleEntity[], orgIds: Set<number> | null): Promise<RoleView[]> {
    const ids = roles.map((r) => Number(r.id));
    const [permCounts, userCounts] = await Promise.all([
      this.roles.permissionCounts(ids),
      this.roles.userCounts(ids, orgIds === null ? null : [...orgIds]),
    ]);
    return roles.map((role) => ({
      id: role.id,
      code: role.code,
      name: role.name,
      description: role.description,
      isSystem: role.is_system === 1,
      permissionCount: permCounts.get(Number(role.id)) ?? 0,
      userCount: userCounts.get(Number(role.id)) ?? 0,
      createdAt: role.created_at
        ? new Date(role.created_at).toISOString()
        : new Date().toISOString(),
      // Mirrors assertRoleMutable: platform scope edits anything; a confined
      // caller only its own tenant's roles (never shared/global ones).
      editable:
        orgIds === null ||
        (role.organization_id != null && orgIds.has(Number(role.organization_id))),
    }));
  }

  private toPermView(p: PermissionEntity): PermissionView {
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      module: p.module,
      page: p.page,
      action: p.action,
    };
  }

  private requireCode(code: string | undefined): string {
    const v = (code ?? '').trim().toUpperCase().replace(/\s+/g, '_');
    if (!v) throw new BadRequestException('Role code is required.');
    if (!CODE_RE.test(v)) {
      throw new BadRequestException(
        'Role code may only contain letters, numbers, hyphens and underscores.',
      );
    }
    if (v.length > 100) throw new BadRequestException('Role code is too long.');
    return v;
  }

  private requireName(name: string | undefined): string {
    const v = (name ?? '').trim();
    if (!v) throw new BadRequestException('Role name is required.');
    if (v.length > 150) throw new BadRequestException('Role name is too long.');
    return v;
  }
}
