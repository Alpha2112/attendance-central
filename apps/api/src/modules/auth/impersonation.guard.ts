import { Injectable, CanActivate, ExecutionContext, ForbiddenException, Inject } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ALLOW_DURING_IMPERSONATION_KEY } from './decorators.js';
import { type AuthUser } from './auth.types.js';

/**
 * Enforces that an active impersonation session is strictly read-only (Phase 6).
 *
 * Runs globally after authentication. When the current principal is inside a
 * "view as tenant" session, any state-changing HTTP method (POST/PUT/PATCH/
 * DELETE) is rejected — the support admin may look, never touch. The single
 * exception is a route explicitly marked @AllowDuringImpersonation(), which is
 * used only by the "stop impersonation" endpoint so the session can be ended.
 *
 * This is method-based, not permission-based, so it holds even though the
 * impersonating admin still carries their full super-admin permission set.
 */
@Injectable()
export class ImpersonationReadOnlyGuard implements CanActivate {
  private static readonly WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  public canActivate(context: ExecutionContext): boolean {
    const req = context
      .switchToHttp()
      .getRequest<{ method?: string; user?: AuthUser }>();
    const user = req.user;
    // Not impersonating, or a read request: nothing to enforce.
    if (!user?.impersonation) return true;
    const method = (req.method || 'GET').toUpperCase();
    if (!ImpersonationReadOnlyGuard.WRITE_METHODS.has(method)) return true;

    const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_DURING_IMPERSONATION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (allowed) return true;

    throw new ForbiddenException(
      'You are viewing this tenant in read-only support mode. Stop impersonation to make changes.',
    );
  }
}
