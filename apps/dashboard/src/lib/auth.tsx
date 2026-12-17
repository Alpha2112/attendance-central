'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';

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
  login: (email: string, password: string) => Promise<LoginOutcome>;
  adoptSession: (token: string, user: AuthUser) => void;
  logout: () => void;
  refresh: () => Promise<void>;
  can: (permission: string) => boolean;
  canAny: (permissions: string[]) => boolean;
}

const TOKEN_KEY = 'auth_token';
/** One-shot message shown on the sign-in page after a session was refused. */
export const AUTH_NOTICE_KEY = 'auth_notice';
/** API error code: a platform admin's session was not opened for this tenant workspace. */
export const WORKSPACE_SWITCH_REQUIRED = 'WORKSPACE_SWITCH_REQUIRED';
const COOKIE_MAX_AGE = 43200; // seconds; matches JWT default (12h)

const AuthContext = createContext<AuthContextValue | null>(null);

function setTokenCookie(token: string) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* ignore */
  }
  // Same-origin cookie so the /api proxy can forward it automatically.
  document.cookie = `${TOKEN_KEY}=${token}; path=/; max-age=${COOKIE_MAX_AGE}; SameSite=Lax`;
}

function clearToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
  document.cookie = `${TOKEN_KEY}=; path=/; max-age=0; SameSite=Lax`;
}

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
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

  const login = useCallback(async (email: string, password: string) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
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

  const logout = useCallback(() => {
    // Record the sign-out on the backend (fire-and-forget; the auth cookie is
    // still present so the proxy forwards it). Never block the logout on it.
    try {
      void fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    clearToken();
    setUser(null);
    if (typeof window !== 'undefined') window.location.href = '/login';
  }, []);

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
      value={{ user, loading, login, adoptSession, logout, refresh, can, canAny }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
