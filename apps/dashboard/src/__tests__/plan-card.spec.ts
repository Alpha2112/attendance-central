import { describe, it, expect } from 'vitest';
import { planCardAction } from '../lib/plan-card';

/** The /billing plan-card button: renew an expired plan, never re-buy one in use. */
const PRO = { code: 'PRO', priceMonthly: 49 };
const FREE = { code: 'FREE', priceMonthly: 0 };

describe('planCardAction', () => {
  it('the plan in use is locked as "Current plan", with no request link', () => {
    expect(
      planCardAction(PRO, { planCode: 'PRO', hasSubscription: true, active: true }),
    ).toMatchObject({
      current: true,
      locked: true,
      renewable: false,
      label: 'Current plan',
      showRequestLink: false,
    });
  });

  it('an expired current plan offers "Renew" and the request link', () => {
    expect(
      planCardAction(PRO, { planCode: 'PRO', hasSubscription: true, active: false }),
    ).toMatchObject({
      current: true,
      locked: false,
      renewable: true,
      label: 'Renew',
      showRequestLink: true,
    });
  });

  it('a suspended workspace cannot pay its way out — stays locked', () => {
    expect(
      planCardAction(PRO, {
        planCode: 'PRO',
        hasSubscription: true,
        active: false,
        suspended: true,
      }),
    ).toMatchObject({ locked: true, renewable: false, label: 'Current plan' });
  });

  it('other plans: "Subscribe", or "Choose" when free; expiry does not change them', () => {
    const expired = { planCode: 'PRO', hasSubscription: true, active: false };
    expect(planCardAction({ code: 'ENTERPRISE', priceMonthly: 99 }, expired)).toMatchObject({
      current: false,
      label: 'Subscribe',
      showRequestLink: true,
    });
    expect(planCardAction(FREE, expired).label).toBe('Choose');
  });

  it('no subscription yet (grandfathered) and no data both behave like "not on this plan"', () => {
    expect(
      planCardAction(PRO, { planCode: null, hasSubscription: false, active: true }).label,
    ).toBe('Subscribe');
    expect(planCardAction(PRO, null)).toMatchObject({
      current: false,
      locked: false,
      label: 'Subscribe',
    });
  });
});
