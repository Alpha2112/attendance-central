/**
 * Sliding sessions — the timing rules, kept pure so they can be tested.
 *
 * A token lives for the idle limit (30 min by default). While the user is
 * active (real input: mouse, keys, touch, scroll — never background polling),
 * the dashboard renews it through POST /api/auth/refresh. With no activity it
 * runs out and the user is signed out. However active, a sign-in ends at its
 * maximum lifetime (7 days by default), shown as `maxExpiresAt`.
 */

/** Warn this long before an idle sign-out. */
export const WARN_BEFORE_MS = 2 * 60 * 1000;
/** Renew at most this often (and only after activity since the last token). */
export const MIN_REFRESH_GAP_MS = 60 * 1000;

export interface TokenTimes {
  /** Issued at (ms). */
  iat: number;
  /** Expires at (ms). */
  exp: number;
}

/** The iat/exp of a JWT (not verified — only used to time the renewal). */
export function tokenTimes(token: string | null | undefined): TokenTimes | null {
  try {
    const body = String(token ?? '').split('.')[1];
    if (!body) return null;
    const json = JSON.parse(
      atob(body.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(body.length / 4) * 4, '=')),
    ) as { iat?: unknown; exp?: unknown };
    if (typeof json.iat !== 'number' || typeof json.exp !== 'number') return null;
    return { iat: json.iat * 1000, exp: json.exp * 1000 };
  } catch {
    return null;
  }
}

export type SessionAction =
  /** Nothing to do. */
  | { kind: 'ok' }
  /** Activity since this token was issued: renew it now. */
  | { kind: 'refresh' }
  /** About to end; `reason` says why (no activity, or the maximum lifetime). */
  | { kind: 'warn'; msLeft: number; reason: 'idle' | 'max' }
  /** It has ended: sign out here. */
  | { kind: 'expired'; reason: 'idle' | 'max' };

/**
 * What to do now. `lastActivity` is the latest real input in any tab (ms);
 * `maxExpiresAt` is the sign-in's hard end when known (ms).
 */
export function nextSessionAction(input: {
  now: number;
  times: TokenTimes;
  lastActivity: number;
  maxExpiresAt?: number | null;
}): SessionAction {
  const { now, times, lastActivity } = input;
  const max = input.maxExpiresAt ?? null;
  // The token can't be renewed past the maximum, so ending there is not idleness.
  const atMax = max != null && times.exp >= max - 1000;
  const reason: 'idle' | 'max' = atMax ? 'max' : 'idle';
  if (now >= times.exp) return { kind: 'expired', reason };
  if (!atMax && lastActivity > times.iat && now - times.iat >= MIN_REFRESH_GAP_MS) {
    return { kind: 'refresh' };
  }
  const msLeft = times.exp - now;
  if (msLeft <= WARN_BEFORE_MS) return { kind: 'warn', msLeft, reason };
  return { kind: 'ok' };
}

/** "1:05" from milliseconds. */
export function formatLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
