import { ForbiddenException } from '@nestjs/common';
import type { DatabaseClient } from '@attendance/database';
import { SUSPENDED_TENANT_STATUSES, isTenantSuspended } from '@attendance/contracts';

/**
 * Self-service billing (sandbox payment, activation code) may verify a PENDING
 * workspace and change its plan, but it must never undo a platform decision:
 * a SUSPENDED or ARCHIVED workspace stays that way until a platform admin
 * reactivates it (tenant-management `setLifecycle`).
 */
export const SELF_SERVICE_BLOCKED_STATUSES = SUSPENDED_TENANT_STATUSES;

export const WORKSPACE_BLOCKED_MESSAGE =
  'This workspace is suspended or archived. Contact support to have it reactivated — payments and activation codes cannot lift a suspension.';

/** Same shared rule the entitlements + delivery pause use (`@attendance/contracts`). */
export function isSelfServiceBlocked(status: unknown): boolean {
  return isTenantSuspended(status);
}

/**
 * Throws 403 when the tenant may not self-serve. Pass `lock` inside a
 * transaction so a concurrent suspension can't slip between check and write.
 */
export async function assertTenantCanSelfServe(
  db: Pick<DatabaseClient, 'query'>,
  tenantId: number,
  lock = false,
): Promise<void> {
  const rows = (await db.query(
    `SELECT status FROM tenants WHERE id = ? LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [tenantId],
  )) as Array<{ status?: unknown }>;
  if (rows[0] && isSelfServiceBlocked(rows[0].status)) {
    throw new ForbiddenException(WORKSPACE_BLOCKED_MESSAGE);
  }
}

/**
 * Activate + verify a tenant via self-service. Only PENDING → ACTIVE; any other
 * status (notably SUSPENDED) is left exactly as the platform set it.
 */
export function selfServiceActivationSql(method: 'PAYMENT' | 'CODE'): string {
  // MySQL evaluates single-table UPDATE assignments left to right, and later
  // ones see earlier results — so `verification_status` must be set LAST, or the
  // method/verified_at CASEs would already see 'VERIFIED' and never fire.
  return `UPDATE tenants
     SET status = CASE WHEN status = 'PENDING' THEN 'ACTIVE' ELSE status END,
         verification_method = CASE WHEN verification_status IN ('UNVERIFIED','PENDING')
           THEN '${method}' ELSE verification_method END,
         verified_at = CASE WHEN verification_status IN ('UNVERIFIED','PENDING') THEN NOW(6) ELSE verified_at END,
         verification_status = CASE WHEN verification_status IN ('UNVERIFIED','PENDING')
           THEN 'VERIFIED' ELSE verification_status END
   WHERE id = ?`;
}
