/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest';

/**
 * Unit tests for `computeNextPayment` — the pure, authoritative decision of
 * whether (and when) a tenant owes a recurring payment. DB-free.
 */

vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));
const { computeNextPayment } = await import('../modules/plans/subscriptions.service.js');

const future = new Date(Date.now() + 30 * 86400000).toISOString();

/** Build a full Entitlements object with sensible defaults, overridden per test. */
function ent(over: Record<string, unknown> = {}): any {
  return {
    hasSubscription: true,
    planCode: 'PRO',
    planName: 'Pro',
    status: 'ACTIVE',
    active: true,
    maxUsers: 25,
    maxDevices: 50,
    deviceModelLimit: 3,
    allowedVendors: null,
    features: {},
    billingCycle: 'MONTHLY',
    currentPeriodEnd: future,
    trialEndsAt: null,
    graceUntil: null,
    priceMonthly: 49,
    priceAnnual: 490,
    currency: 'USD',
    ...over,
  };
}

describe('computeNextPayment', () => {
  it('a paid monthly plan is recurring, dated to the period end, monthly price', () => {
    const np = computeNextPayment(ent());
    expect(np).toMatchObject({
      recurring: true,
      date: future,
      amount: 49,
      currency: 'USD',
      billingCycle: 'MONTHLY',
      reason: null,
    });
  });

  it('a paid annual plan uses the annual price', () => {
    const np = computeNextPayment(ent({ billingCycle: 'ANNUAL' }));
    expect(np.recurring).toBe(true);
    expect(np.amount).toBe(490);
    expect(np.billingCycle).toBe('ANNUAL');
  });

  it('a paid plan on TRIAL still owes a payment at period end', () => {
    const np = computeNextPayment(ent({ status: 'TRIAL' }));
    expect(np.recurring).toBe(true);
    expect(np.date).toBe(future);
  });

  it('a free plan (price 0) is not recurring', () => {
    const np = computeNextPayment(ent({ priceMonthly: 0, priceAnnual: 0, planCode: 'FREE' }));
    expect(np.recurring).toBe(false);
    expect(np.reason).toBe('FREE_PLAN');
    expect(np.date).toBeNull();
  });

  it('a cancelled plan is not recurring but keeps the access-until date', () => {
    const np = computeNextPayment(ent({ status: 'CANCELED' }));
    expect(np.recurring).toBe(false);
    expect(np.reason).toBe('CANCELED');
    expect(np.date).toBe(future); // access until period end, but no renewal
  });

  it('no subscription (grandfathered) is not recurring', () => {
    const np = computeNextPayment(
      ent({ hasSubscription: false, planCode: null, priceMonthly: null, priceAnnual: null }),
    );
    expect(np.recurring).toBe(false);
    expect(np.reason).toBe('NO_SUBSCRIPTION');
  });
});
