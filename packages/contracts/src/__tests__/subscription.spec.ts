import { describe, it, expect } from 'vitest';
import {
  isSubscriptionUsable,
  parseJsonColumn,
  resolveFeatureFlag,
  subscriptionBlockAfter,
} from '../subscription/index.js';

const NOW = Date.parse('2026-06-15T12:00:00Z');
const past = '2026-06-01T00:00:00Z';
const future = '2026-07-01T00:00:00Z';

describe('subscription rules (shared by API entitlements and the outbox dispatcher)', () => {
  it('grace_until takes precedence over current_period_end', () => {
    expect(subscriptionBlockAfter({ grace_until: future, current_period_end: past })).toBe(
      Date.parse(future),
    );
    expect(isSubscriptionUsable({ grace_until: future, current_period_end: past }, NOW)).toBe(true);
    expect(isSubscriptionUsable({ grace_until: past, current_period_end: future }, NOW)).toBe(
      false,
    );
  });

  it('no end date means usable; the boundary instant is still usable', () => {
    expect(isSubscriptionUsable({}, NOW)).toBe(true);
    expect(isSubscriptionUsable({ current_period_end: new Date(NOW) }, NOW)).toBe(true);
    expect(isSubscriptionUsable({ current_period_end: new Date(NOW - 1) }, NOW)).toBe(false);
  });

  it('ignores empty/invalid dates instead of treating them as expired', () => {
    expect(subscriptionBlockAfter({ grace_until: '', current_period_end: future })).toBe(
      Date.parse(future),
    );
    expect(subscriptionBlockAfter({ grace_until: 'not-a-date' })).toBeNull();
  });

  it('override key wins over the plan; plan row decides otherwise; no row = off', () => {
    expect(resolveFeatureFlag('webhooks', 0, { webhooks: true })).toBe(true);
    expect(resolveFeatureFlag('webhooks', 1, '{"webhooks":false}')).toBe(false);
    expect(resolveFeatureFlag('webhooks', 1, { export: false })).toBe(true);
    expect(resolveFeatureFlag('webhooks', '1', null)).toBe(true);
    expect(resolveFeatureFlag('webhooks', 0, null)).toBe(false);
    expect(resolveFeatureFlag('webhooks', null, null)).toBe(false);
  });

  it('parseJsonColumn tolerates strings, objects and garbage', () => {
    expect(parseJsonColumn('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonColumn({ a: 1 })).toEqual({ a: 1 });
    expect(parseJsonColumn('nope')).toBeNull();
    expect(parseJsonColumn(null)).toBeNull();
  });
});

describe('isTenantSuspended (platform lifecycle stop)', () => {
  it('SUSPENDED and ARCHIVED stop the workspace; anything else does not', async () => {
    const { isTenantSuspended } = await import('../subscription/index.js');
    expect(isTenantSuspended('SUSPENDED')).toBe(true);
    expect(isTenantSuspended('archived')).toBe(true);
    for (const s of ['ACTIVE', 'PENDING', null, undefined, '']) {
      expect(isTenantSuspended(s)).toBe(false);
    }
  });
});
