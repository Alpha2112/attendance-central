/**
 * What the main button on a /billing plan card does. Pure, so the rules are
 * unit-tested without rendering the page:
 *  - the plan you are on and can use → "Current plan" (nothing to do);
 *  - the plan you are on but it EXPIRED → "Renew" (pay again, or request approval);
 *  - a platform suspension is not lifted by paying → stays "Current plan";
 *  - any other plan → "Choose" (free) or "Subscribe".
 */
export interface PlanCardEntitlements {
  planCode?: string | null;
  hasSubscription?: boolean;
  active?: boolean;
  suspended?: boolean;
}

export interface PlanCardAction {
  /** This card is the workspace's plan. */
  current: boolean;
  /** Button disabled because there is nothing to buy (in-use current plan). */
  locked: boolean;
  /** The current plan has expired and can be renewed from this card. */
  renewable: boolean;
  label: 'Current plan' | 'Renew' | 'Choose' | 'Subscribe';
  /** Show the "Request approval instead" link. */
  showRequestLink: boolean;
}

export function planCardAction(
  plan: { code: string; priceMonthly: number | string },
  e: PlanCardEntitlements | null | undefined,
): PlanCardAction {
  const current = e?.planCode === plan.code;
  const renewable = Boolean(current && e?.hasSubscription && !e?.active && !e?.suspended);
  const locked = current && !renewable;
  const label = locked
    ? 'Current plan'
    : renewable
      ? 'Renew'
      : Number(plan.priceMonthly) === 0
        ? 'Choose'
        : 'Subscribe';
  return { current, locked, renewable, label, showRequestLink: !locked };
}
