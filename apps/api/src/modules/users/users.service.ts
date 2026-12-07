import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { DatabaseClient, UserRepository, RoleRepository, hashPassword } from '@attendance/database';
import { type TenantContext } from '../auth/auth.types.js';
import { activeTenantScope } from '../auth/tenant-scope.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';

export interface UserRoleView {
  id: number;
  code: string;
  name: string;
}

export interface UserView {
  id: number;
  email: string;
  fullName: string;
  avatarUrl: string | null;
  status: string;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  roles: UserRoleView[];
  createdAt: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class UsersService {
  private readonly users: UserRepository;
  private readonly roles: RoleRepository;

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
  ) {
    this.users = new UserRepository(this.db);
    this.roles = new RoleRepository(this.db);
  }

  public async list(tenant?: TenantContext): Promise<UserView[]> {
    const rows = await this.users.list();
    const orgIds = await this.tenantOrgIds(tenant);
    const scoped = orgIds ? rows.filter((u) => orgIds.has(Number(u.organization_id))) : rows;
    const views = await Promise.all(
      scoped.map(async (u) => {
        const roles = await this.users.getRoles(u.id);
        return this.toView(u, roles);
      }),
    );
    return views;
  }

  public async getOne(id: number, tenant?: TenantContext): Promise<UserView> {
    const u = await this.users.findById(id);
    if (!u) throw new NotFoundException(`User ${id} not found`);
    await this.assertInTenant(Number(u.organization_id), tenant, `User ${id} not found`);
    const roles = await this.users.getRoles(id);
    return this.toView(u, roles);
  }

  /**
   * The set of organization ids that belong to the caller's tenant, or null for
   * platform scope (no restriction). Users have no tenant_id column, so tenant
   * membership is resolved through the user's organization.
   */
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

  /** Throws 404 when `organizationId` is not inside the caller's tenant. */
  private async assertInTenant(
    organizationId: number,
    tenant: TenantContext | undefined,
    message = 'User not found',
  ): Promise<void> {
    if (!tenant || activeTenantScope(tenant).all) return;
    const orgIds = await this.tenantOrgIds(tenant);
    if (!orgIds || !orgIds.has(Number(organizationId))) {
      throw new NotFoundException(message);
    }
  }

  public async create(
    dto: {
      email?: string;
      fullName?: string;
      password?: string;
      status?: string;
      roleIds?: number[];
    },
    tenant?: TenantContext,
  ): Promise<UserView> {
    const email = this.requireEmail(dto.email);
    const fullName = this.requireName(dto.fullName);
    const password = this.requirePassword(dto.password);
    // Subscription enforcement (Phase 3): respect the tenant's user limit.
    if (tenant && tenant.scope === 'TENANT' && tenant.tenantId != null) {
      await this.entitlements.assertCanAddUser(tenant.tenantId);
    }
    if (await this.users.findByEmail(email)) {
      throw new BadRequestException(`A user with email "${email}" already exists.`);
    }
    const passwordHash = await hashPassword(password);
    // Workspace-confined callers create users in that workspace's organization.
    const organizationId =
      tenant && !activeTenantScope(tenant).all ? tenant.organizationId : undefined;
    await this.assertRolesAssignable(dto.roleIds ?? [], tenant);
    const id = await this.users.create({
      email,
      fullName,
      passwordHash,
      organizationId,
      status: dto.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
      mustChangePassword: true,
    });
    await this.assignValidRoles(id, dto.roleIds ?? [], tenant);
    return this.getOne(id, tenant);
  }

  public async update(
    id: number,
    dto: { email?: string; fullName?: string; status?: string; avatarUrl?: string | null },
    tenant?: TenantContext,
  ): Promise<UserView> {
    const existing = await this.users.findById(id);
    if (!existing) throw new NotFoundException(`User ${id} not found`);
    await this.assertInTenant(Number(existing.organization_id), tenant, `User ${id} not found`);
    const patch: { email?: string; fullName?: string; status?: string; avatarUrl?: string | null } =
      {};
    if (dto.email !== undefined) {
      const email = this.requireEmail(dto.email);
      const clash = await this.users.findByEmail(email);
      if (clash && clash.id !== id) {
        throw new BadRequestException(`A user with email "${email}" already exists.`);
      }
      patch.email = email;
    }
    if (dto.fullName !== undefined) patch.fullName = this.requireName(dto.fullName);
    if (dto.status !== undefined) patch.status = dto.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
    if (dto.avatarUrl !== undefined) patch.avatarUrl = dto.avatarUrl;
    await this.users.update(id, patch);
    return this.getOne(id, tenant);
  }

  public async setStatus(
    id: number,
    active: boolean,
    actingUserId: number,
    tenant?: TenantContext,
  ): Promise<UserView> {
    const existing = await this.users.findById(id);
    if (!existing) throw new NotFoundException(`User ${id} not found`);
    await this.assertInTenant(Number(existing.organization_id), tenant, `User ${id} not found`);
    if (!active && id === actingUserId) {
      throw new ForbiddenException('You cannot deactivate your own account.');
    }
    await this.users.update(id, { status: active ? 'ACTIVE' : 'INACTIVE' });
    return this.getOne(id, tenant);
  }

  public async resetPassword(
    id: number,
    newPassword?: string,
    tenant?: TenantContext,
  ): Promise<{ success: true }> {
    const existing = await this.users.findById(id);
    if (!existing) throw new NotFoundException(`User ${id} not found`);
    await this.assertInTenant(Number(existing.organization_id), tenant, `User ${id} not found`);
    const password = this.requirePassword(newPassword);
    const passwordHash = await hashPassword(password);
    await this.users.update(id, { passwordHash, mustChangePassword: true });
    return { success: true };
  }

  public async assignRoles(
    id: number,
    roleIds: number[],
    tenant?: TenantContext,
  ): Promise<UserView> {
    const existing = await this.users.findById(id);
    if (!existing) throw new NotFoundException(`User ${id} not found`);
    await this.assertInTenant(Number(existing.organization_id), tenant, `User ${id} not found`);
    await this.assertRolesAssignable(roleIds, tenant);
    await this.assignValidRoles(id, roleIds, tenant);
    return this.getOne(id, tenant);
  }

  public async remove(
    id: number,
    actingUserId: number,
    tenant?: TenantContext,
  ): Promise<{ success: true }> {
    const existing = await this.users.findById(id);
    if (!existing) throw new NotFoundException(`User ${id} not found`);
    await this.assertInTenant(Number(existing.organization_id), tenant, `User ${id} not found`);
    if (id === actingUserId) {
      throw new ForbiddenException('You cannot delete your own account.');
    }
    await this.users.delete(id);
    return { success: true };
  }

  // ---------------- helpers ----------------

  /**
   * A tenant-confined caller (a tenant admin, or a platform admin acting inside a
   * workspace) may only assign tenant-level roles — never a role that grants any
   * permission beyond TENANT_ADMIN's (e.g. SUPER_ADMIN or ADMIN). This stops a
   * tenant from minting a platform/super-admin account. Platform scope on the
   * global console (no workspace) is unrestricted.
   */
  private async assertRolesAssignable(roleIds: number[], tenant?: TenantContext): Promise<void> {
    // A genuine platform admin (SUPER_ADMIN → PLATFORM scope) may assign any role
    // — including SUPER_ADMIN alongside TENANT_ADMIN — even while workspace-confined
    // for operational data. Only true tenant users are restricted to tenant roles.
    if (!tenant || tenant.scope === 'PLATFORM') return;
    const unique = [...new Set(roleIds.map((r) => Number(r)).filter((r) => Number.isFinite(r)))];
    if (unique.length === 0) return;
    const placeholders = unique.map(() => '?').join(',');
    // Roles among the requested set that grant a permission TENANT_ADMIN lacks.
    const offending = (await this.db.query(
      `SELECT DISTINCT r.id, r.name, r.code
         FROM roles r
         JOIN role_permissions rp ON rp.role_id = r.id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE r.id IN (${placeholders})
          AND p.code NOT IN (
            SELECT p2.code FROM roles tr
              JOIN role_permissions rp2 ON rp2.role_id = tr.id
              JOIN permissions p2 ON p2.id = rp2.permission_id
            WHERE tr.code = 'TENANT_ADMIN'
          )`,
      unique,
    )) as Array<{ id: number; name: string; code: string }>;
    if (offending.length > 0) {
      const names = offending.map((r) => r.name || r.code).join(', ');
      throw new ForbiddenException(
        `You can only assign tenant-level roles. Not permitted: ${names}.`,
      );
    }
  }

  private async assignValidRoles(
    userId: number,
    roleIds: number[],
    tenant?: TenantContext,
  ): Promise<void> {
    const unique = [...new Set(roleIds.map((r) => Number(r)).filter((r) => Number.isFinite(r)))];
    // Tenant isolation: a confined caller may only assign global/system roles
    // (organization_id NULL) or roles owned by its own tenant's organizations.
    // null = no restriction (unconfined platform admin).
    const orgIds = await this.tenantOrgIds(tenant);
    for (const rid of unique) {
      const role = await this.roles.findById(rid);
      if (!role) {
        throw new BadRequestException(`Role ${rid} does not exist.`);
      }
      if (orgIds && role.organization_id != null && !orgIds.has(Number(role.organization_id))) {
        // Same message as a missing role so a foreign role is not revealed.
        throw new BadRequestException(`Role ${rid} does not exist.`);
      }
    }
    await this.users.setRoles(userId, unique);
  }

  private requireEmail(email: string | undefined): string {
    const v = (email ?? '').trim().toLowerCase();
    if (!v || !EMAIL_RE.test(v)) throw new BadRequestException('A valid email is required.');
    return v;
  }

  private requireName(name: string | undefined): string {
    const v = (name ?? '').trim();
    if (!v) throw new BadRequestException('Full name is required.');
    if (v.length > 255) throw new BadRequestException('Full name is too long.');
    return v;
  }

  private requirePassword(password: string | undefined): string {
    const v = password ?? '';
    if (v.length < 8) throw new BadRequestException('Password must be at least 8 characters.');
    return v;
  }

  private toView(
    u: import('@attendance/database').UserEntity,
    roles: import('@attendance/database').RoleEntity[],
  ): UserView {
    return {
      id: u.id,
      email: u.email,
      fullName: u.full_name,
      avatarUrl: u.avatar_url,
      status: u.status,
      mustChangePassword: u.must_change_password === 1,
      lastLoginAt: u.last_login_at ? new Date(u.last_login_at).toISOString() : null,
      roles: roles.map((r) => ({ id: r.id, code: r.code, name: r.name })),
      createdAt: u.created_at ? new Date(u.created_at).toISOString() : new Date().toISOString(),
    };
  }
}
