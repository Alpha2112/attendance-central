/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Injectable,
  Inject,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';
import { type AuthUser } from '../auth/auth.types.js';
import { FEATURE_CODES, RETIRED_FEATURE_CODES } from '../entitlements/entitlements.service.js';

export interface PlanDto {
  code?: string;
  name?: string;
  description?: string | null;
  priceMonthly?: number;
  priceAnnual?: number;
  currency?: string;
  maxUsers?: number | null;
  maxDevices?: number | null;
  deviceModelLimit?: number | null;
  allowedVendors?: string[] | null;
  trialDays?: number;
  isPublic?: boolean;
  status?: string;
  sortOrder?: number;
  features?: Record<string, boolean>;
}

/** A plan a tenant may see / buy / request: public and ACTIVE (not hidden, not archived). */
export function isPurchasablePlan(p: { is_public?: unknown; status?: unknown }): boolean {
  return Number(p.is_public) === 1 && String(p.status) === 'ACTIVE';
}

@Injectable()
export class PlansService {
  constructor(@Inject(DatabaseClient) private readonly db: DatabaseClient) {}

  private assertPlatform(user: AuthUser): void {
    if (user.scope !== 'PLATFORM') {
      throw new ForbiddenException('Only a platform administrator can manage plans.');
    }
  }

  private async featuresFor(planId: number): Promise<Record<string, boolean>> {
    const rows = (await this.db.query(
      'SELECT feature_code, enabled FROM plan_features WHERE plan_id = ?',
      [planId],
    )) as any[];
    const out: Record<string, boolean> = Object.fromEntries(FEATURE_CODES.map((f) => [f, false]));
    for (const r of rows) {
      if (RETIRED_FEATURE_CODES.has(r.feature_code)) continue; // kept in DB, not offered
      out[r.feature_code] = Number(r.enabled) === 1;
    }
    return out;
  }

  private view(p: any, features: Record<string, boolean>): Record<string, unknown> {
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      priceMonthly: Number(p.price_monthly),
      priceAnnual: Number(p.price_annual),
      currency: p.currency,
      maxUsers: p.max_users == null ? null : Number(p.max_users),
      maxDevices: p.max_devices == null ? null : Number(p.max_devices),
      deviceModelLimit: p.device_model_limit == null ? null : Number(p.device_model_limit),
      allowedVendors:
        p.allowed_vendors == null
          ? null
          : typeof p.allowed_vendors === 'string'
            ? JSON.parse(p.allowed_vendors)
            : p.allowed_vendors,
      trialDays: Number(p.trial_days ?? 0),
      isPublic: Number(p.is_public) === 1,
      status: p.status,
      sortOrder: Number(p.sort_order ?? 0),
      features,
    };
  }

  /** Platform sees all plans; others see only public, active plans (for upgrades). */
  public async list(user: AuthUser): Promise<Record<string, unknown>[]> {
    const where = user.scope === 'PLATFORM' ? '' : "WHERE is_public = 1 AND status = 'ACTIVE'";
    const plans = (await this.db.query(
      `SELECT * FROM plans ${where} ORDER BY sort_order ASC, id ASC`,
    )) as any[];
    return Promise.all(plans.map(async (p) => this.view(p, await this.featuresFor(p.id))));
  }

  /**
   * With a `user` (the HTTP route) visibility matches `list`: a hidden or retired
   * plan is a 404 to non-platform callers. Internal calls (create/update/remove,
   * already platform-asserted) omit `user` and see every plan.
   */
  public async get(id: number, user?: AuthUser): Promise<Record<string, unknown>> {
    const rows = (await this.db.query('SELECT * FROM plans WHERE id = ? LIMIT 1', [id])) as any[];
    const hidden = !!user && user.scope !== 'PLATFORM' && !!rows[0] && !isPurchasablePlan(rows[0]);
    if (!rows[0] || hidden) {
      throw new NotFoundException(`Plan ${id} not found`);
    }
    return this.view(rows[0], await this.featuresFor(id));
  }

  public async create(user: AuthUser, dto: PlanDto): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    const code = (dto.code || '').trim().toUpperCase().replace(/\s+/g, '_');
    if (!code) throw new BadRequestException('Plan code is required.');
    if (!dto.name?.trim()) throw new BadRequestException('Plan name is required.');
    const exists = (await this.db.query('SELECT id FROM plans WHERE code = ? LIMIT 1', [
      code,
    ])) as any[];
    if (exists[0]) throw new BadRequestException(`A plan with code "${code}" already exists.`);

    const res = (await this.db.query(
      `INSERT INTO plans (code, name, description, price_monthly, price_annual, currency,
         max_users, max_devices, device_model_limit, allowed_vendors, trial_days, is_public, status, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        code,
        dto.name.trim(),
        dto.description ?? null,
        dto.priceMonthly ?? 0,
        dto.priceAnnual ?? 0,
        dto.currency || 'USD',
        dto.maxUsers ?? null,
        dto.maxDevices ?? null,
        dto.deviceModelLimit ?? null,
        dto.allowedVendors ? JSON.stringify(dto.allowedVendors.map((v) => v.toUpperCase())) : null,
        dto.trialDays ?? 0,
        dto.isPublic === false ? 0 : 1,
        dto.status || 'ACTIVE',
        dto.sortOrder ?? 0,
      ],
    )) as any;
    const id = res.insertId as number;
    await this.writeFeatures(id, dto.features);
    return this.get(id);
  }

  public async update(user: AuthUser, id: number, dto: PlanDto): Promise<Record<string, unknown>> {
    this.assertPlatform(user);
    await this.get(id); // 404 if missing
    const map: Array<[string, unknown]> = [
      ['name', dto.name?.trim()],
      ['description', dto.description],
      ['price_monthly', dto.priceMonthly],
      ['price_annual', dto.priceAnnual],
      ['currency', dto.currency],
      ['max_users', dto.maxUsers],
      ['max_devices', dto.maxDevices],
      ['device_model_limit', dto.deviceModelLimit],
      ['trial_days', dto.trialDays],
      ['is_public', dto.isPublic == null ? undefined : dto.isPublic ? 1 : 0],
      ['status', dto.status],
      ['sort_order', dto.sortOrder],
    ];
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [col, val] of map) {
      if (val !== undefined) {
        sets.push(`${col} = ?`);
        params.push(val);
      }
    }
    if (dto.allowedVendors !== undefined) {
      sets.push('allowed_vendors = ?');
      params.push(
        dto.allowedVendors ? JSON.stringify(dto.allowedVendors.map((v) => v.toUpperCase())) : null,
      );
    }
    if (sets.length > 0) {
      params.push(id);
      await this.db.query(`UPDATE plans SET ${sets.join(', ')} WHERE id = ?`, params);
    }
    if (dto.features) await this.writeFeatures(id, dto.features);
    return this.get(id);
  }

  public async remove(user: AuthUser, id: number): Promise<{ archived: boolean }> {
    this.assertPlatform(user);
    await this.get(id);
    const inUse = (await this.db.query(
      'SELECT COUNT(*) AS n FROM subscriptions WHERE plan_id = ?',
      [id],
    )) as any[];
    if (Number(inUse[0]?.n ?? 0) > 0) {
      // Preserve referential integrity — archive rather than delete when in use.
      await this.db.query("UPDATE plans SET status = 'ARCHIVED' WHERE id = ?", [id]);
      return { archived: true };
    }
    await this.db.query('DELETE FROM plans WHERE id = ?', [id]);
    return { archived: false };
  }

  private async writeFeatures(planId: number, features?: Record<string, boolean>): Promise<void> {
    if (!features) {
      // Ensure all feature rows exist (default disabled) so the editor shows them.
      for (const f of FEATURE_CODES) {
        await this.db.query(
          'INSERT IGNORE INTO plan_features (plan_id, feature_code, enabled) VALUES (?, ?, 0)',
          [planId, f],
        );
      }
      return;
    }
    for (const f of FEATURE_CODES) {
      const enabled = features[f] ? 1 : 0;
      await this.db.query(
        `INSERT INTO plan_features (plan_id, feature_code, enabled) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE enabled = VALUES(enabled)`,
        [planId, f, enabled],
      );
    }
  }
}
