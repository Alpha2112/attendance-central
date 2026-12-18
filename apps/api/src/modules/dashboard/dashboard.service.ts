/* eslint-disable @typescript-eslint/no-explicit-any */
import { Injectable, Inject } from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { type AuthUser } from '../auth/auth.types.js';
import { toTenantContext } from '../auth/decorators.js';
import { activeTenantScope } from '../auth/tenant-scope.js';

/**
 * Dashboard summary (SaaS Phase 4). A tenant admin sees their OWN tenant's
 * resource usage, plan, remaining capacity and warnings; a platform admin sees
 * the platform-wide aggregate. All tenant figures are scoped by tenant_id.
 */
@Injectable()
export class DashboardService {
  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
  ) {}

  private async n(sql: string, params: unknown[] = []): Promise<number> {
    const r = (await this.db.query(sql, params)) as any[];
    return Number(r[0]?.n ?? 0);
  }

  public async summary(user: AuthUser): Promise<Record<string, unknown>> {
    // The platform-wide aggregate is shown ONLY to an unconfined platform admin
    // (no workspace host — e.g. localhost). Inside any workspace (a true tenant,
    // or a platform admin on an admin/tenant host) the dashboard is confined to
    // that workspace's tenant, matching every other operational page. Cross-tenant
    // oversight lives in the role-gated Platform Administration pages.
    const active = activeTenantScope(toTenantContext(user));
    if (active.all) return this.platformSummary();
    return this.tenantSummary(active.tenantId);
  }

  private async platformSummary(): Promise<Record<string, unknown>> {
    const [tenants, activeTenants, devices, users, punchLogs, deliveries] = await Promise.all([
      this.n('SELECT COUNT(*) AS n FROM tenants'),
      this.n("SELECT COUNT(*) AS n FROM tenants WHERE status = 'ACTIVE'"),
      this.n('SELECT COUNT(*) AS n FROM devices'),
      this.n('SELECT COUNT(*) AS n FROM users'),
      this.n('SELECT COUNT(*) AS n FROM attendance_logs'),
      this.db.query(
        `SELECT COUNT(*) AS total, SUM(status = 'SUCCESS') AS success
         FROM delivery_attempts WHERE created_at >= DATE_SUB(NOW(6), INTERVAL 1 DAY)`,
      ) as Promise<any[]>,
    ]);
    const d = (deliveries as any[])[0] ?? {};
    return {
      scope: 'PLATFORM',
      kpis: {
        tenants,
        activeTenants,
        devices,
        users,
        punchLogs,
        deliveries24h: Number(d.total ?? 0),
        deliverySuccess24h: Number(d.success ?? 0),
      },
    };
  }

  private async tenantSummary(tid: number | null): Promise<Record<string, unknown>> {
    if (tid == null) {
      return { scope: 'TENANT', kpis: {}, entitlements: await this.entitlements.resolve(null) };
    }

    const [entitlements, usage, featureUsage] = await Promise.all([
      this.entitlements.resolve(tid),
      this.entitlements.usage(tid),
      this.entitlements.featureUsageCounts(tid, 30),
    ]);

    const [punchLast30, deliveries, syncJobs] = await Promise.all([
      this.n(
        'SELECT COUNT(*) AS n FROM attendance_logs WHERE tenant_id = ? AND created_at >= DATE_SUB(NOW(6), INTERVAL 30 DAY)',
        [tid],
      ),
      this.db.query(
        `SELECT COUNT(*) AS total, SUM(da.status = 'SUCCESS') AS success
         FROM delivery_attempts da JOIN integrations i ON i.id = da.integration_id
         WHERE i.tenant_id = ? AND da.created_at >= DATE_SUB(NOW(6), INTERVAL 1 DAY)`,
        [tid],
      ) as Promise<any[]>,
      this.n(
        'SELECT COUNT(*) AS n FROM sync_jobs sj JOIN devices d ON d.id = sj.device_id WHERE d.tenant_id = ?',
        [tid],
      ),
    ]);
    const dv = (deliveries as any[])[0] ?? {};

    // Remaining capacity + near-limit warnings.
    const remaining = (used: number, max: number | null) =>
      max == null ? null : Math.max(0, max - used);
    const warnings: string[] = [];
    const near = (used: number, max: number | null, label: string) => {
      if (max != null && max > 0 && used / max >= 0.8) {
        warnings.push(
          `You are using ${used} of ${max} ${label} (${Math.round((used / max) * 100)}%).`,
        );
      }
    };
    near(usage.users, entitlements.maxUsers, 'users');
    near(usage.devices, entitlements.maxDevices, 'devices');
    near(usage.deviceModels, entitlements.deviceModelLimit, 'device models');
    if (entitlements.suspended) {
      warnings.unshift(
        'This workspace is suspended by the platform — changes and webhook delivery are paused until it is reactivated. Contact support.',
      );
    } else if (entitlements.hasSubscription && !entitlements.active) {
      warnings.push('Your subscription has expired — renew to continue creating or syncing.');
    } else if (entitlements.hasSubscription && entitlements.currentPeriodEnd) {
      const end = new Date(entitlements.currentPeriodEnd).getTime();
      const days = Math.ceil((end - Date.now()) / 86400000);
      if (days >= 0 && days <= 7) warnings.push(`Your subscription renews in ${days} day(s).`);
    }

    return {
      scope: 'TENANT',
      kpis: {
        users: usage.users,
        devices: usage.devices,
        deviceModels: usage.deviceModels,
        punchLogs: usage.punchLogs,
        punchLogsLast30d: punchLast30,
        deliveries24h: Number(dv.total ?? 0),
        deliverySuccess24h: Number(dv.success ?? 0),
        syncJobs,
      },
      entitlements,
      usage,
      remaining: {
        users: remaining(usage.users, entitlements.maxUsers),
        devices: remaining(usage.devices, entitlements.maxDevices),
        deviceModels: remaining(usage.deviceModels, entitlements.deviceModelLimit),
      },
      featureUsage,
      warnings,
    };
  }
}
