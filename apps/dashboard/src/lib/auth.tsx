'use client';

import React, { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react';
import { formatLeft, nextSessionAction, tokenTimes } from './session-timing';

export interface AuthUser {
  id: number;
  email: string;
  fullName: string;
  status: string;
  mustChangePassword: boolean;
  roles: string[];
  permissions: string[];
  scope?: 'PLATFORM' | 'TENANT';
  tenantSubdomain?: string | null;
}

/** Result of the password step: a session, or a two-step challenge to complete. */
export type LoginOutcome =
  | { kind: 'session'; user: AuthUser }
  | { kind: 'mfa'; mode: 'enroll' | 'verify'; challenge: string };

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  /** `remember`: remember this browser for 30 days (skips the two-step code). */
  login: (email: string, password: string, remember?: boolean) => Promise<LoginOutcome>;
  adoptSession: (token: string, user: AuthUser) => void;
  /** Signs out this sign-in on the server (this host and every workspace it opened). */
  logout: () => Promise<void>;
  /** Signs out every sign-in of this account, on every device. */
  logoutAll: () => Promise<void>;
  refresh: () => Promise<void>;
  can: (permission: string) => boolean;
  canAny: (permissions: string[]) => boolean;
}

const TOKEN_KEY = 'auth_token';
/** One-shot message shown on the sign-in page after a session was refused. */
export const AUTH_NOTICE_KEY = 'auth_notice';
/** API error code: a platform admin's session was not opened for this tenant workspace. */
export const WORKSPACE_SWITCH_REQUIRED = 'WORKSPACE_SWITCH_REQUIRED';
const COOKIE_MAX_AGE = 1800; // seconds; fallback when the token's expiry can't be read
/** Latest real input (ms) in any tab of this host: drives the sliding renewal. */
const ACTIVITY_KEY = 'last_activity';
/** The sign-in's hard end (ms), from the last renewal. */
const MAX_EXPIRES_KEY = 'session_max_expires_at';

const AuthContext = createContext<AuthContextValue | null>(null);

function setTokenCookie(token: string) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* ignore */
  }
  // Same-origin cookie so the /api proxy can forward it automatically. It
  // lives as long as the token (sliding sessions renew both).
  const times = tokenTimes(token);
  const maxAge = times
    ? Math.max(1, Math.floor((times.exp - Date.now()) / 1000))
    : COOKIE_MAX_AGE;
  document.cookie = `${TOKEN_KEY}=${token}; path=/; max-age=${maxAge}; SameSite=Lax`;
}

function clearToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(MAX_EXPIRES_KEY);
  } catch {
    /* ignore */
  }
  document.cookie = `${TOKEN_KEY}=; path=/; max-age=0; SameSite=Lax`;
}

/**
 * Forgets this host's stored session (token + cookie) without touching any
 * other host. Used by the central sign-in hosts (landing / auth) once the
 * session has been handed to the user's workspace: the workspace keeps its own
 * copy, and signing out there must not leave a live session behind here.
 */
export function forgetLocalSession(): void {
  clearToken();
}

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function readNumber(key: string): number {
  try {
    return Number(localStorage.getItem(key)) || 0;
  } catch {
    return 0;
  }
}

function writeNumber(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* ignore */
  }
}

/** Real input that counts as activity (background polling never does). */
const ACTIVITY_EVENTS = ['mousedown', 'mousemove', 'keydown', 'touchstart', 'wheel', 'scroll'];

/**
 * Sliding sessions: while someone is signed in, renews the token after real
 * activity, warns before an idle sign-out, and signs out here when the
 * session has ended (idle limit or maximum lifetime). Tabs of the same host
 * share the token and the last-activity time through localStorage.
 */
function useSlidingSession(
  active: boolean,
  onEnded: (reason: 'idle' | 'max' | 'ended') => void,
): { warning: { msLeft: number; reason: 'idle' | 'max' } | null; stay: () => void } {
  const [warning, setWarning] = useState<{ msLeft: number; reason: 'idle' | 'max' } | null>(null);
  const busy = useRef(false);
  const ended = useRef(onEnded);
  ended.current = onEnded;

  const tick = useCallback(async () => {
    const token = readToken();
    const times = tokenTimes(token);
    if (!token || !times) return;
    const action = nextSessionAction({
      now: Date.now(),
      times,
      lastActivity: readNumber(ACTIVITY_KEY),
      maxExpiresAt: readNumber(MAX_EXPIRES_KEY) || null,
    });
    if (action.kind === 'expired') {
      setWarning(null);
      ended.current(action.reason);
      return;
    }
    if (action.kind === 'warn') {
      setWarning({ msLeft: action.msLeft, reason: action.reason });
      return;
    }
    setWarning(null);
    if (action.kind !== 'refresh' || busy.current) return;
    busy.current = true;
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as { token?: string; maxExpiresAt?: string };
        // Another tab may have signed out meanwhile: only replace a live token.
        if (data.token && readToken()) {
          setTokenCookie(data.token);
          const max = Date.parse(String(data.maxExpiresAt ?? ''));
          if (Number.isFinite(max)) writeNumber(MAX_EXPIRES_KEY, max);
        }
      } else if (res.status === 401) {
        ended.current('ended'); // signed out elsewhere, or the sign-in ended
      }
    } catch {
      /* offline: try again on the next tick */
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    if (!active) {
      setWarning(null);
      return;
    }
    let last = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - last < 5000) return; // throttle writes
      last = now;
      writeNumber(ACTIVITY_KEY, now);
    };
    onActivity();
    for (const e of ACTIVITY_EVENTS) window.addEventListener(e, onActivity, { passive: true });
    const timer = setInterval(() => void tick(), 15_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, onActivity);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active, tick]);

  // While warning, count down every second so the bar shows the time left.
  useEffect(() => {
    if (!warning) return;
    const t = setInterval(() => void tick(), 1000);
    return () => clearInterval(t);
  }, [warning, tick]);

  const stay = useCallback(() => {
    writeNumber(ACTIVITY_KEY, Date.now());
    void tick();
  }, [tick]);

  return { warning, stay };
}

const ENDED_NOTICE: Record<'idle' | 'max' | 'ended', string> = {
  idle: 'You were signed out after a period of inactivity. Please sign in again.',
  max: 'Your sign-in reached its time limit. Please sign in again.',
  ended: 'Your session has ended. Please sign in again.',
};

/**
 * Asks the API to end the session(s) before the token is forgotten here. Kept
 * alive across the page change and capped at 1.5 s so a slow or unreachable
 * API never blocks signing out locally.
 */
async function endServerSession(path: string): Promise<void> {
  try {
    await Promise.race([
      fetch(path, { method: 'POST', keepalive: true }),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
  } catch {
    /* signing out locally still happens */
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    const token = readToken();
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const res = await fetch('/api/auth/me', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (res.ok) {
        setUser((await res.json()) as AuthUser);
      } else {
        // A platform admin's session from a sign-in on this tenant host is
        // refused here; tell them why on the sign-in page.
        if (res.status === 403) {
          const body = await res.json().catch(() => null);
          if (body?.error?.code === WORKSPACE_SWITCH_REQUIRED) {
            try {
              sessionStorage.setItem(AUTH_NOTICE_KEY, String(body.error.message || ''));
            } catch {
              /* ignore */
            }
          }
        }
        clearToken();
        setUser(null);
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onSessionEnded = useCallback((reason: 'idle' | 'max' | 'ended') => {
    try {
      sessionStorage.setItem(AUTH_NOTICE_KEY, ENDED_NOTICE[reason]);
    } catch {
      /* ignore */
    }
    clearToken();
    setUser(null);
    if (typeof window !== 'undefined') window.location.href = '/login';
  }, []);
  const { warning, stay } = useSlidingSession(!!user, onSessionEnded);

  const login = useCallback(async (email: string, password: string, remember = false) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(remember ? { email, password, remember: true } : { email, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.message || data?.message || 'Login failed.');
    }
    // Platform admins: password accepted, two-step code still required. No
    // session exists yet, so nothing is stored.
    if (data?.mfaRequired && data?.challenge) {
      return {
        kind: 'mfa',
        mode: data.mfaRequired === 'enroll' ? 'enroll' : 'verify',
        challenge: String(data.challenge),
      } as LoginOutcome;
    }
    setTokenCookie(data.token);
    setUser(data.user as AuthUser);
    return { kind: 'session', user: data.user as AuthUser } as LoginOutcome;
  }, []);

  // Adopts a session minted elsewhere (Phase C cross-subdomain handoff): stores
  // the token for THIS host and sets the user, with no extra round-trip.
  const adoptSession = useCallback((token: string, u: AuthUser) => {
    setTokenCookie(token);
    setUser(u);
    setLoading(false);
  }, []);

  const signOut = useCallback(async (path: string) => {
    // The server ends the session first (the auth cookie is still present, so
    // the proxy forwards it); then this host forgets the token.
    await endServerSession(path);
    clearToken();
    setUser(null);
    if (typeof window !== 'undefined') window.location.href = '/login';
  }, []);
  const logout = useCallback(() => signOut('/api/auth/logout'), [signOut]);
  const logoutAll = useCallback(() => signOut('/api/auth/logout-all'), [signOut]);

  const can = useCallback(
    (permission: string) => !!user && user.permissions.includes(permission),
    [user],
  );
  const canAny = useCallback(
    (permissions: string[]) => !!user && permissions.some((p) => user.permissions.includes(p)),
    [user],
  );

  return (
    <AuthContext.Provider
      value={{ user, loading, login, adoptSession, logout, logoutAll, refresh, can, canAny }}
    >
      {children}
      {warning && user && (
        <div
          role="alertdialog"
          aria-live="assertive"
          aria-label="Session ending"
          className="fixed inset-x-0 bottom-4 z-[100] mx-auto flex w-[min(92vw,34rem)] items-center gap-3 rounded-xl border border-amber-500/40 bg-card px-4 py-3 text-sm text-foreground shadow-lg"
        >
          <span className="flex-1">
            {warning.reason === 'max'
              ? `Your sign-in reaches its time limit in ${formatLeft(warning.msLeft)}. Save your work, then sign in again.`
              : `You will be signed out in ${formatLeft(warning.msLeft)} because of inactivity.`}
          </span>
          {warning.reason === 'idle' && (
            <button
              type="button"
              onClick={stay}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90"
            >
              Stay signed in
            </button>
          )}
        </div>
      )}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
