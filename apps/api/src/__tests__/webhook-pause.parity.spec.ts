/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect } from 'vitest';
import { isWebhookDeliveryPaused } from '@attendance/integration';
import { EntitlementsService } from '../modules/entitlements/entitlements.service.js';

/**
 * Drift guard. The "is webhook delivery allowed" rule lives in TWO places:
 *  - the API  — EntitlementsService.featureViolation(tenant, 'webhooks') (gates writes);
 *  - the dispatcher — isWebhookDeliveryPaused (packages/integration; gates live delivery).
 * They must agree for every subscription state, or a tenant could be blocked in
 * the UI but still delivered to (or the reverse). This runs BOTH real
 * implementations over the same rows and asserts identical verdicts.
 */

const now = Date.now();
const past = new Date(now - 60 * 60_000);
const future = new Date(now + 60 * 60_000);

interface Case {
  name: string;
  grace_until: Date | null;
  current_period_end: Date | null;
  override_features: Record<string, unknown> | string | null;
  /** plan_features.enabled for webhooks; undefined = the plan has no row for it. */
  plan_webhooks?: 0 | 1;
}

const CASES: Case[] = [
  {
    name: 'active, plan has webhooks',
    grace_until: null,
    current_period_end: future,
    override_features: null,
    plan_webhooks: 1,
  },
  {
    name: 'active, plan lacks webhooks',
    grace_until: null,
    current_period_end: future,
    override_features: null,
    plan_webhooks: 0,
  },
  {
    name: 'active, plan has no webhooks row',
    grace_until: null,
    current_period_end: future,
    override_features: null,
  },
  {
    name: 'no period end at all, plan has webhooks',
    grace_until: null,
    current_period_end: null,
    override_features: null,
    plan_webhooks: 1,
  },
  {
    name: 'expired (period end passed), has webhooks',
    grace_until: null,
    current_period_end: past,
    override_features: null,
    plan_webhooks: 1,
  },
  {
    name: 'period end passed but in grace',
    grace_until: future,
    current_period_end: past,
    override_features: null,
    plan_webhooks: 1,
  },
  {
    name: 'grace passed, period end in future',
    grace_until: past,
    current_period_end: future,
    override_features: null,
    plan_webhooks: 1,
  },
  {
    name: 'override grants webhooks',
    grace_until: null,
    current_period_end: future,
    override_features: { webhooks: true },
    plan_webhooks: 0,
  },
  {
    name: 'override revokes webhooks (JSON string)',
    grace_until: null,
    current_period_end: future,
    override_features: '{"webhooks":false}',
    plan_webhooks: 1,
  },
  {
    name: 'override of another feature only',
    grace_until: null,
    current_period_end: future,
    override_features: { export: true },
    plan_webhooks: 0,
  },
  {
    name: 'expired even with override granting',
    grace_until: null,
    current_period_end: past,
    override_features: { webhooks: true },
    plan_webhooks: 1,
  },
];

/** A DatabaseClient stub serving one subscription + its plan feature rows. */
const dbFor = (c: Case) =>
  ({
    query: async (sql: string) => {
      if (/FROM tenants t[\s\S]*LEFT JOIN subscriptions s[\s\S]*LEFT JOIN plans p/i.test(sql)) {
        return [
          {
            tenant_id: 1,
            plan_id: 9,
            status: 'ACTIVE',
            plan_code: 'P',
            grace_until: c.grace_until,
            current_period_end: c.current_period_end,
            override_features: c.override_features,
          },
        ];
      }
      if (/FROM plan_features WHERE plan_id/i.test(sql)) {
        return c.plan_webhooks === undefined
          ? []
          : [{ feature_code: 'webhooks', enabled: c.plan_webhooks }];
      }
      return [];
    },
  }) as any;

describe('webhook pause parity — API entitlements ≡ dispatcher pause rule', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const apiBlocked =
      (await new EntitlementsService(dbFor(c)).featureViolation(1, 'webhooks')) !== null;
    const dispatcherPaused = isWebhookDeliveryPaused(
      {
        organization_id: 1,
        tenant_id: 1,
        grace_until: c.grace_until,
        current_period_end: c.current_period_end,
        override_features: c.override_features,
        plan_webhooks: c.plan_webhooks ?? null,
      },
      now,
    );
    expect(dispatcherPaused).toBe(apiBlocked);
  });

  it('a tenant with NO subscription delivers on both sides (grandfathered)', async () => {
    const none = { query: async () => [] } as any;
    expect(await new EntitlementsService(none).featureViolation(1, 'webhooks')).toBeNull();
    const nullSub = {
      query: async () => [{ tenant_status: 'ACTIVE', status: null, plan_id: null }],
    } as any;
    expect(await new EntitlementsService(nullSub).featureViolation(1, 'webhooks')).toBeNull();
    expect(
      isWebhookDeliveryPaused({
        organization_id: 1,
        tenant_id: 1,
        tenant_status: 'ACTIVE',
        has_subscription: 0,
        grace_until: null,
        current_period_end: null,
        override_features: null,
        plan_webhooks: null,
      }),
    ).toBe(false);
  });

  it.each([
    ['SUSPENDED', true],
    ['SUSPENDED', false],
    ['ARCHIVED', true],
  ] as const)(
    'a %s tenant (subscribed=%s) is blocked by the API AND held by the dispatcher',
    async (tenantStatus, subscribed) => {
      const row = subscribed
        ? {
            tenant_status: tenantStatus,
            tenant_id: 1,
            plan_id: 9,
            status: 'ACTIVE',
            plan_code: 'P',
          }
        : { tenant_status: tenantStatus, status: null, plan_id: null };
      const api = {
        query: async (sql: string) =>
          /FROM tenants t/i.test(sql)
            ? [row]
            : /FROM plan_features/i.test(sql)
              ? [{ feature_code: 'webhooks', enabled: 1 }]
              : [],
      } as any;
      const v = await new EntitlementsService(api).featureViolation(1, 'webhooks');
      expect(v?.error).toBe('WORKSPACE_SUSPENDED');
      expect(
        isWebhookDeliveryPaused({
          organization_id: 1,
          tenant_id: 1,
          tenant_status: tenantStatus,
          has_subscription: subscribed ? 1 : 0,
          grace_until: null,
          current_period_end: null,
          override_features: null,
          plan_webhooks: subscribed ? 1 : null,
        }),
      ).toBe(true);
    },
  );
});
