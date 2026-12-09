import { describe, it, expect } from 'vitest';
import { daysUntil, paymentCountdown, formatAmount, type NextPayment } from '../lib/next-payment';

/**
 * Unit tests for the next-payment countdown formatter — the client-side half of
 * the feature. The server decides the date; these turn it into the live label.
 */

const now = new Date(2026, 11, 8, 12, 0, 0); // local Mon 8 Dec 2026, noon

/** An ISO date `n` calendar days from `now` (local), at noon to avoid DST edges. */
function inDays(n: number): string {
  const d = new Date(now);
  d.setDate(d.getDate() + n);
  return d.toISOString();
}

function recurring(date: string): NextPayment {
  return {
    recurring: true,
    date,
    amount: 49,
    currency: 'USD',
    billingCycle: 'MONTHLY',
    reason: null,
  };
}

describe('daysUntil', () => {
  it('counts whole calendar days regardless of the time of day', () => {
    expect(daysUntil(inDays(12), now)).toBe(12);
    expect(daysUntil(inDays(0), now)).toBe(0);
    expect(daysUntil(inDays(-2), now)).toBe(-2);
  });
});

describe('paymentCountdown', () => {
  it('formats a far-off payment', () => {
    expect(paymentCountdown(recurring(inDays(365)), now)).toMatchObject({
      label: 'Next payment in 365 days',
      tone: 'upcoming',
    });
  });

  it('formats 12 and 3 days', () => {
    expect(paymentCountdown(recurring(inDays(12)), now).label).toBe('Next payment in 12 days');
    expect(paymentCountdown(recurring(inDays(3)), now).label).toBe('Next payment in 3 days');
  });

  it('says "tomorrow" at exactly one day', () => {
    expect(paymentCountdown(recurring(inDays(1)), now)).toMatchObject({
      label: 'Next payment tomorrow',
      tone: 'upcoming',
    });
  });

  it('says "due today" at zero days', () => {
    expect(paymentCountdown(recurring(inDays(0)), now)).toMatchObject({
      label: 'Payment due today',
      tone: 'due',
    });
  });

  it('says "overdue" in the past', () => {
    expect(paymentCountdown(recurring(inDays(-1)), now)).toMatchObject({
      label: 'Payment overdue',
      tone: 'overdue',
    });
  });

  it('shows nothing when there is no recurring payment', () => {
    expect(paymentCountdown(null, now).tone).toBe('none');
    expect(paymentCountdown({ ...recurring(inDays(5)), recurring: false }, now).tone).toBe('none');
    expect(paymentCountdown({ ...recurring(inDays(5)), date: null }, now).tone).toBe('none');
  });
});

describe('formatAmount', () => {
  it('formats whole and fractional amounts, and skips when unknown', () => {
    expect(formatAmount(recurring(inDays(5)))).toBe('USD 49');
    expect(formatAmount({ ...recurring(inDays(5)), amount: 49.5 })).toBe('USD 49.50');
    expect(formatAmount({ ...recurring(inDays(5)), amount: null })).toBeNull();
  });
});
