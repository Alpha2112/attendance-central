import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import {
  DatabaseClient,
  RoleRepository,
  PermissionRepository,
  type RoleEntity,
  type PermissionEntity,
} from '@attendance/database';
import { type TenantContext } from '../auth/auth.types.js';
import { activeTenantScope } from '../auth/tenant-scope.js';

export interface RoleView {
  id: number;
  code: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissionCount: number;
  userCount: number;
  createdAt: string;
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

const CODE_RE = /^[A-Za-z0-9_-]+$/;
const SUPER_ADMIN_CODE = 'SUPER_ADMIN';

@Injectable()
export class RolesService {
  private readonly roles: RoleRepository;
  private readonly permissions: PermissionRepository;

  constructor(@Inject(DatabaseClient) private readonly db: DatabaseClient) {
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
    return Promise.all(visible.map((r) => this.toView(r)));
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
          WHERE tr.code = 'TENANT_ADMIN'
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
    const view = await this.toView(role);
    const permissionIds = await this.roles.getPermissionIds(id);
    return { ...view, permissionIds };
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
    if (await this.roles.findByCode(code)) {
      throw new BadRequestException(`A role with code "${code}" already exists.`);
    }
    // Workspace-confined callers create roles owned by that workspace's org, so
    // the role is visible/editable only within that tenant. Platform (unconfined)
    // callers create global roles.
    const organizationId =
      tenant && !activeTenantScope(tenant).all ? tenant.organizationId : null;
    const id = await this.roles.create({
      code,
      name,
      description: dto.description ?? null,
      isSystem: false,
      organizationId,
    });
    await this.roles.setPermissions(id, await this.validPermissionIds(dto.permissionIds ?? [], tenant));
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
  ): Promise<RoleDetail> {
    const role = await this.roles.findById(id);
    if (!role) throw new NotFoundException(`Role ${id} not found`);
    await this.assertRoleMutable(role, tenant);
    if (role.code === SUPER_ADMIN_CODE) {
      throw new BadRequestException(
        'The Super Admin role always has every permission and cannot be narrowed.',
      );
    }
    await this.roles.setPermissions(id, await this.validPermissionIds(permissionIds, tenant));
    return this.getOne(id, tenant);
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

  private async validPermissionIds(ids: number[], tenant?: TenantContext): Promise<number[]> {
    const unique = [...new Set(ids.map((i) => Number(i)).filter((i) => Number.isFinite(i)))];
    if (unique.length === 0) return [];
    const found = await this.permissions.listByIds(unique);
    const foundIds = new Set(found.map((p) => p.id));
    const missing = unique.filter((i) => !foundIds.has(i));
    if (missing.length > 0) {
      throw new BadRequestException(`Unknown permission id(s): ${missing.join(', ')}.`);
    }
    // A true tenant user can only grant tenant-level permissions — never a
    // platform permission (so a tenant role can't escalate beyond TENANT_ADMIN).
    // A platform admin is unrestricted.
    if (tenant && tenant.scope === 'TENANT') {
      const allowed = await this.tenantAllowedPermissionCodes();
      const forbidden = found.filter((p) => !allowed.has(String(p.code)));
      if (forbidden.length > 0) {
        const names = forbidden.map((p) => p.code).join(', ');
        throw new ForbiddenException(
          `You can only grant tenant-level permissions. Not permitted: ${names}.`,
        );
      }
    }
    return unique;
  }

  /** The permission codes a tenant may grant — exactly TENANT_ADMIN's set. */
  private async tenantAllowedPermissionCodes(): Promise<Set<string>> {
    const rows = (await this.db.query(
      `SELECT p.code FROM roles r
         JOIN role_permissions rp ON rp.role_id = r.id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE r.code = 'TENANT_ADMIN'`,
    )) as Array<{ code: string }>;
    return new Set(rows.map((r) => String(r.code)));
  }

  private async toView(role: RoleEntity): Promise<RoleView> {
    const [permIds, userCount] = await Promise.all([
      this.roles.getPermissionIds(role.id),
      this.roles.userCount(role.id),
    ]);
    return {
      id: role.id,
      code: role.code,
      name: role.name,
      description: role.description,
      isSystem: role.is_system === 1,
      permissionCount: permIds.length,
      userCount,
      createdAt: role.created_at
        ? new Date(role.created_at).toISOString()
        : new Date().toISOString(),
    };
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
