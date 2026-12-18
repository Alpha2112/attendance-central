/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Retired plan features (manual_webhook_delivery): never shown in the plan
 * catalog/editor and never written again — but their plan_features rows are
 * left in place (no data deleted).
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn() }));
vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));
const { PlansService } = await import('../modules/plans/plans.service.js');
const { RETIRED_FEATURE_CODES, FEATURE_CODES } =
  await import('../modules/entitlements/entitlements.service.js');

const db = { query: h.dbQuery } as any;
beforeEach(() => vi.clearAllMocks());

describe('PlansService — retired features', () => {
  it('manual_webhook_delivery is retired and no longer an offered feature', () => {
    expect(RETIRED_FEATURE_CODES.has('manual_webhook_delivery')).toBe(true);
    expect(FEATURE_CODES as readonly string[]).not.toContain('manual_webhook_delivery');
  });

  it('featuresFor hides a retired row that still exists in the DB', async () => {
    h.dbQuery.mockResolvedValue([
      { feature_code: 'manual_webhook_delivery', enabled: 1 },
      { feature_code: 'webhooks', enabled: 1 },
    ]);
    const out = await (new PlansService(db) as any).featuresFor(1);
    expect(out).not.toHaveProperty('manual_webhook_delivery');
    expect(out.webhooks).toBe(true);
  });

  it('writeFeatures never writes (or deletes) a retired feature row', async () => {
    h.dbQuery.mockResolvedValue({});
    await (new PlansService(db) as any).writeFeatures(1, {
      webhooks: true,
      manual_webhook_delivery: true,
    });
    const sqlParams = h.dbQuery.mock.calls.map((c) => [String(c[0]), c[1] as unknown[]]);
    expect(sqlParams.some(([, p]) => p?.includes('manual_webhook_delivery'))).toBe(false);
    expect(sqlParams.some(([sql]) => /DELETE/i.test(sql))).toBe(false);
  });
});
