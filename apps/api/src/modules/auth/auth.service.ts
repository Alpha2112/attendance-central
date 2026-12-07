import {
  Injectable,
  Inject,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import {
  DatabaseClient,
  UserRepository,
  OrganizationRepository,
  hashPassword,
  verifyPassword,
} from '@attendance/database';
import type { AppConfig } from '@attendance/config';
import { CONFIG_TOKEN } from '../config/config.module.js';
import { signJwt, verifyJwt } from './jwt.util.js';
import { type AuthUser, PLATFORM_ROLE } from './auth.types.js';
import { AuditService } from '../audit/audit.service.js';
import { TokensService } from '../tokens/tokens.service.js';

/** Where a user should land after a central sign-in (Phase C handoff). */
export interface HandoffDestination {
  kind: 'admin' | 'tenant' | 'legacy';
  subdomain: string | null;
}

export interface AuthContext {
  ip?: string | null;
  userAgent?: string | null;
  correlationId?: string | null;
}

@Injectable()
export class AuthService {
  private readonly users: UserRepository;
  private readonly orgs: OrganizationRepository;

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(TokensService) private readonly tokens: TokensService,
  ) {
    this.users = new UserRepository(this.db);
    this.orgs = new OrganizationRepository(this.db);
  }

  /** Validates credentials and returns a signed JWT plus the resolved principal. */
  public async login(
    email: string,
    password: string,
    ctx: AuthContext = {},
  ): Promise<{ token: string; expiresIn: number; user: AuthUser }> {
    const normalizedEmail = (email || '').trim().toLowerCase();
    const user = await this.users.findByEmail(normalizedEmail);
    // Always run a verification to reduce user-enumeration timing differences.
    const ok = user ? await verifyPassword(password, user.password_hash) : false;
    if (!user || !ok) {
      this.audit.record({
        actorType: user ? 'USER' : 'ANONYMOUS',
        actorId: user ? String(user.id) : normalizedEmail || 'unknown',
        actorName: user ? user.full_name : normalizedEmail,
        action: 'LOGIN_FAILED',
        module: 'Authentication',
        description: `Failed login attempt for "${normalizedEmail}".`,
        resourceType: 'auth',
        status: 'FAILED',
        ipAddress: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        correlationId: ctx.correlationId ?? null,
      });
      throw new UnauthorizedException('Invalid email or password.');
    }
    if (String(user.status).toUpperCase() !== 'ACTIVE') {
      this.audit.record({
        actorType: 'USER',
        actorId: String(user.id),
        actorName: user.full_name,
        action: 'LOGIN_BLOCKED',
        module: 'Authentication',
        description: `Login blocked — account "${normalizedEmail}" is deactivated.`,
        resourceType: 'auth',
        status: 'UNAUTHORIZED',
        ipAddress: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        correlationId: ctx.correlationId ?? null,
      });
      throw new ForbiddenException('This account is deactivated. Contact an administrator.');
    }
    // Phase 2: block sign-in until the email is verified (pre-existing accounts
    // were grandfathered as verified by migration 017).
    if (user.email_verified_at == null) {
      this.audit.record({
        actorType: 'USER',
        actorId: String(user.id),
        actorName: user.full_name,
        action: 'LOGIN_BLOCKED',
        module: 'Authentication',
        description: `Login blocked — email not verified for "${normalizedEmail}".`,
        resourceType: 'auth',
        status: 'UNAUTHORIZED',
        ipAddress: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        correlationId: ctx.correlationId ?? null,
      });
      throw new ForbiddenException(
        'Please verify your email before signing in. Check your inbox or request a new link.',
      );
    }

    await this.users.touchLastLogin(user.id);
    const token = signJwt(
      { sub: user.id, email: user.email },
      this.config.JWT_SECRET,
      this.config.JWT_EXPIRES_IN_SECONDS,
    );
    const authUser = await this.loadAuthUser(user.id);
    if (!authUser) throw new UnauthorizedException('Account could not be loaded.');
    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: authUser.fullName,
      actorRole: authUser.roles[0] ?? null,
      action: 'LOGIN',
      module: 'Authentication',
      description: `User "${authUser.email}" signed in.`,
      resourceType: 'auth',
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
    return { token, expiresIn: this.config.JWT_EXPIRES_IN_SECONDS, user: authUser };
  }

  /** Records a sign-out event (the token itself is discarded client-side). */
  public logout(user: AuthUser, ctx: AuthContext = {}): void {
    this.audit.record({
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      actorRole: user.roles[0] ?? null,
      action: 'LOGOUT',
      module: 'Authentication',
      description: `User "${user.email}" signed out.`,
      resourceType: 'auth',
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
  }

  /** Verifies a bearer token and loads the fresh principal (roles/permissions live). */
  public async authenticate(token: string): Promise<AuthUser | null> {
    const payload = verifyJwt(token, this.config.JWT_SECRET);
    if (!payload) return null;
    return this.loadAuthUser(payload.sub);
  }

  /**
   * Builds the AuthUser (roles + permissions + tenant context) from the database.
   * Tenant context is resolved here on every request, not carried in the JWT, so
   * existing sessions become tenant-scoped without needing to re-login.
   */
  public async loadAuthUser(userId: number): Promise<AuthUser | null> {
    const user = await this.users.findById(userId);
    if (!user) return null;
    if (String(user.status).toUpperCase() !== 'ACTIVE') return null;
    const [roles, permissions] = await Promise.all([
      this.users.getRoles(userId),
      this.users.getPermissionCodes(userId),
    ]);
    const roleCodes = roles.map((r) => r.code);

    // Resolve the tenant that owns the user's organization (the isolation
    // boundary). Super admins operate at PLATFORM scope and bypass isolation.
    const organizationId = Number(user.organization_id) || 1;
    const org = await this.orgs.findById(organizationId);
    const tenantId = org?.tenant_id != null ? Number(org.tenant_id) : null;
    const scope = roleCodes.includes(PLATFORM_ROLE) ? 'PLATFORM' : 'TENANT';

    // The tenant's workspace subdomain, used for host-match checks (Phase C).
    let tenantSubdomain: string | null = null;
    if (tenantId != null) {
      const trows = (await this.db.query('SELECT subdomain FROM tenants WHERE id = ? LIMIT 1', [
        tenantId,
      ])) as Array<{ subdomain: string | null }>;
      tenantSubdomain = trows[0]?.subdomain ?? null;
    }

    const principal: AuthUser = {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      status: user.status,
      mustChangePassword: user.must_change_password === 1,
      roles: roleCodes,
      permissions,
      organizationId,
      tenantId,
      tenantSubdomain,
      scope,
      impersonation: null,
    };

    // Phase 6: only platform admins can impersonate, so the extra lookup is
    // confined to them. An active session rebinds the principal to the target
    // tenant (reusing all Phase 1 isolation for reads); writes are blocked by
    // ImpersonationReadOnlyGuard. Identity (id/email) stays the admin's.
    if (scope === 'PLATFORM') {
      const imp = await this.resolveImpersonation(user.id);
      if (imp) {
        principal.scope = 'TENANT';
        principal.tenantId = imp.tenantId;
        principal.organizationId = imp.organizationId ?? organizationId;
        principal.impersonation = {
          sessionId: imp.sessionId,
          tenantId: imp.tenantId,
          tenantName: imp.tenantName,
          adminUserId: user.id,
          expiresAt: imp.expiresAt,
        };
      }
    }

    return principal;
  }

  /**
   * Returns the platform admin's active, unexpired impersonation session (if
   * any), resolving a representative organization for the target tenant so that
   * organization-scoped reads confine correctly. Expired rows are ignored.
   */
  private async resolveImpersonation(adminUserId: number): Promise<{
    sessionId: number;
    tenantId: number;
    tenantName: string | null;
    organizationId: number | null;
    expiresAt: string;
  } | null> {
    try {
      const rows = (await this.db.query(
        `SELECT s.id, s.tenant_id, s.expires_at, t.name AS tenant_name,
                (SELECT o.id FROM organizations o WHERE o.tenant_id = s.tenant_id ORDER BY o.id ASC LIMIT 1) AS org_id
           FROM impersonation_sessions s
           JOIN tenants t ON t.id = s.tenant_id
          WHERE s.admin_user_id = ? AND s.status = 'ACTIVE' AND s.expires_at > NOW(6)
          ORDER BY s.id DESC LIMIT 1`,
        [adminUserId],
      )) as Array<{
        id: number;
        tenant_id: number;
        expires_at: string | Date;
        tenant_name: string | null;
        org_id: number | null;
      }>;
      const row = rows[0];
      if (!row) return null;
      return {
        sessionId: Number(row.id),
        tenantId: Number(row.tenant_id),
        tenantName: row.tenant_name ?? null,
        organizationId: row.org_id != null ? Number(row.org_id) : null,
        expiresAt: new Date(row.expires_at as string).toISOString(),
      };
    } catch {
      // Table missing (pre-migration) or transient error: never block auth.
      return null;
    }
  }

  // --------------------------------------------------------------------------
  // Cross-subdomain sign-in handoff (Phase C)
  // --------------------------------------------------------------------------

  /**
   * Issues a short-lived, single-use handoff ticket for the authenticated user
   * and the destination workspace they should land on (their tenant subdomain,
   * or the admin host for a platform admin). The ticket is exchanged on the
   * destination host for that host's own session — no broad cross-domain cookie.
   */
  public async issueHandoff(
    user: AuthUser,
  ): Promise<{ ticket: string; destination: HandoffDestination }> {
    const ticket = await this.tokens.issue(user.id, 'AUTH_HANDOFF');
    return { ticket, destination: this.resolveDestination(user) };
  }

  private resolveDestination(user: AuthUser): HandoffDestination {
    if (user.scope === 'PLATFORM') return { kind: 'admin', subdomain: null };
    if (user.tenantSubdomain) return { kind: 'tenant', subdomain: user.tenantSubdomain };
    return { kind: 'legacy', subdomain: null };
  }

  /**
   * Consumes a handoff ticket (single-use, short TTL) and mints a fresh JWT for
   * the destination host. Fails closed if the ticket is unknown/used/expired.
   */
  public async exchangeHandoff(
    ticket: string,
  ): Promise<{ token: string; expiresIn: number; user: AuthUser }> {
    const userId = await this.tokens.consume('AUTH_HANDOFF', (ticket || '').trim());
    if (!userId) {
      throw new UnauthorizedException('This sign-in link has expired. Please sign in again.');
    }
    const authUser = await this.loadAuthUser(userId);
    if (!authUser) throw new UnauthorizedException('Account could not be loaded.');
    const token = signJwt(
      { sub: userId, email: authUser.email },
      this.config.JWT_SECRET,
      this.config.JWT_EXPIRES_IN_SECONDS,
    );
    this.audit.record({
      actorType: 'USER',
      actorId: String(userId),
      actorName: authUser.fullName,
      actorRole: authUser.roles[0] ?? null,
      action: 'AUTH_HANDOFF',
      module: 'Authentication',
      description: `Cross-workspace sign-in completed for "${authUser.email}".`,
      resourceType: 'auth',
      status: 'SUCCESS',
    });
    return { token, expiresIn: this.config.JWT_EXPIRES_IN_SECONDS, user: authUser };
  }

  public async changePassword(
    userId: number,
    currentPassword: string,
    newPassword: string,
    ctx: AuthContext = {},
  ): Promise<void> {
    const user = await this.users.findById(userId);
    if (!user) throw new UnauthorizedException('Account not found.');
    const ok = await verifyPassword(currentPassword, user.password_hash);
    if (!ok) {
      this.audit.record({
        actorType: 'USER',
        actorId: String(userId),
        actorName: user.full_name,
        action: 'CHANGE_PASSWORD',
        module: 'Authentication',
        description: 'Password change failed — current password incorrect.',
        resourceType: 'user',
        resourceId: String(userId),
        status: 'FAILED',
        ipAddress: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        correlationId: ctx.correlationId ?? null,
      });
      throw new BadRequestException('Current password is incorrect.');
    }
    if (!newPassword || newPassword.length < 8) {
      throw new BadRequestException('New password must be at least 8 characters.');
    }
    const passwordHash = await hashPassword(newPassword);
    await this.users.update(userId, { passwordHash, mustChangePassword: false });
    this.audit.record({
      actorType: 'USER',
      actorId: String(userId),
      actorName: user.full_name,
      action: 'CHANGE_PASSWORD',
      module: 'Authentication',
      description: 'User changed their password.',
      resourceType: 'user',
      resourceId: String(userId),
      status: 'SUCCESS',
      ipAddress: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      correlationId: ctx.correlationId ?? null,
    });
  }
}
