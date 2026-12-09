/**
 * Shared helpers for the "next payment" countdown, used by both the Billing page
 * and the global footer reminder so they always agree. The server (`/subscriptions/me`
 * → `nextPayment`) decides WHETHER a payment is expected and on what DATE; these
 * helpers turn that date into a live, human-friendly countdown on the client.
 */

export type NoPaymentReason = 'NO_SUBSCRIPTION' | 'FREE_PLAN' | 'CANCELED';

export interface NextPayment {
  recurring: boolean;
  date: string | null;
  amount: number | null;
  currency: string | null;
  billingCycle: string | null;
  reason: NoPaymentReason | null;
}

export type CountdownTone = 'upcoming' | 'due' | 'overdue' | 'none';

export interface Countdown {
  label: string;
  tone: CountdownTone;
  /** Whole calendar days until the date (negative = overdue), or null when no date. */
  days: number | null;
}

/**
 * Whole calendar days from today until `dateIso`, in the viewer's local timezone.
 * Both ends are normalised to local midnight so partial hours never cause an
 * off-by-one (e.g. a date later "today" reads as 0, not 1).
 */
export function daysUntil(dateIso: string, now: Date = new Date()): number {
  const target = new Date(dateIso);
  if (Number.isNaN(target.getTime())) return NaN;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(
    target.getFullYear(),
    target.getMonth(),
    target.getDate(),
  ).getTime();
  return Math.round((startOfTarget - startOfToday) / 86_400_000);
}

/**
 * Turns the server's `nextPayment` into a countdown. Returns tone `none` (empty
 * label) whenever there is nothing to show — no recurring payment, or no date —
 * so callers can simply hide the reminder.
 */
export function paymentCountdown(
  np: NextPayment | null | undefined,
  now: Date = new Date(),
): Countdown {
  if (!np || !np.recurring || !np.date) return { label: '', tone: 'none', days: null };
  const days = daysUntil(np.date, now);
  if (Number.isNaN(days)) return { label: '', tone: 'none', days: null };
  if (days < 0) return { label: 'Payment overdue', tone: 'overdue', days };
  if (days === 0) return { label: 'Payment due today', tone: 'due', days };
  if (days === 1) return { label: 'Next payment tomorrow', tone: 'upcoming', days };
  return { label: `Next payment in ${days} days`, tone: 'upcoming', days };
}

/** Formats the next-payment amount, e.g. "USD 49". */
export function formatAmount(np: NextPayment | null | undefined): string | null {
  if (!np || np.amount == null) return null;
  const n = Number(np.amount);
  if (Number.isNaN(n)) return null;
  return `${np.currency ?? ''} ${n % 1 === 0 ? n : n.toFixed(2)}`.trim();
}
