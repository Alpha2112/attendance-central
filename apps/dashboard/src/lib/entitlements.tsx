'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { useAuth } from './auth';
import type { NextPayment } from './next-payment';

/**
 * Subscription feature keys enforced by the backend (mirror of the API's
 * FEATURE_CODES). Kept in sync by the plan editor; the UI only needs the keys it
 * gates on. Extend this list when the API adds a new enforceable feature.
 */
export const FEATURE_CODES = [
  'manual_sync',
  'bulk_import',
  'webhooks',
  'punch_log_recovery',
  'export',
] as const;
export type FeatureCode = (typeof FEATURE_CODES)[number];

/** Resources that carry a usage limit (mirror of the API's Usage shape). */
export type LimitedResource = 'users' | 'devices' | 'deviceModels';

/** The tenant's resolved entitlements (shape of `/api/subscriptions/me`.entitlements). */
export interface Entitlements {
  hasSubscription: boolean;
  planCode: string | null;
  planName: string | null;
  status: string | null;
  active: boolean;
  /** Tenant lifecycle status (ACTIVE | PENDING | SUSPENDED | ARCHIVED). */
  tenantStatus?: string | null;
  /** The platform suspended/archived the workspace: writes + delivery paused. */
  suspended?: boolean;
  maxUsers: number | null;
  maxDevices: number | null;
  deviceModelLimit: number | null;
  allowedVendors: string[] | null;
  features: Record<string, boolean>;
  billingCycle: string | null;
  currentPeriodEnd: string | null;
  trialEndsAt: string | null;
  graceUntil: string | null;
  priceMonthly: number | null;
  priceAnnual: number | null;
  currency: string | null;
}

export interface Usage {
  users: number;
  devices: number;
  deviceModels: number;
  punchLogs: number;
}

interface MeResponse {
  entitlements: Entitlements | null;
  usage: Usage | null;
  warnings?: string[];
  nextPayment?: NextPayment | null;
}

interface EntitlementsContextValue {
  entitlements: Entitlements | null;
  usage: Usage | null;
  warnings: string[];
  nextPayment: NextPayment | null;
  loading: boolean;
  /** True once a fetch has resolved at least once (locks only render after this). */
  loaded: boolean;
  /**
   * Whether the active plan includes a feature. Fails OPEN while unknown (before
   * the first load, or on error) and for grandfathered tenants with no plan — the
   * backend is always the authoritative gate, so the UI never hard-blocks on a
   * stale/missing entitlement.
   */
  hasFeature: (feature: FeatureCode) => boolean;
  /**
   * Workspace writable right now: not suspended by the platform and the
   * subscription not expired past grace. Unknown → true.
   */
  isActive: boolean;
  /** The platform suspended/archived this workspace (paying can't lift it). */
  isSuspended: boolean;
  /** Whether a limited resource is at or over its plan cap. Unknown → false. */
  limitReached: (resource: LimitedResource) => boolean;
  /** The cap for a resource (null = unlimited / unknown). */
  limitFor: (resource: LimitedResource) => number | null;
  /** Current usage for a resource (null = unknown). */
  usageFor: (resource: LimitedResource) => number | null;
  /**
   * The signed-in user is a platform admin. The backend lets them act past a
   * tenant's plan (support) but audits every such override — the UI shows an
   * "admin override" marker instead of a hard lock.
   */
  isPlatform: boolean;
  refresh: () => Promise<void>;
}

const EntitlementsContext = createContext<EntitlementsContextValue | null>(null);

export function EntitlementsProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [data, setData] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    if (!user) {
      setData(null);
      setLoaded(false);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/subscriptions/me', { cache: 'no-store' });
      if (res.ok) {
        setData((await res.json()) as MeResponse);
        setLoaded(true);
      }
    } catch {
      /* fail open — backend still enforces; UI simply doesn't show locks */
    } finally {
      setLoading(false);
    }
  }, [user]);

  // (Re)load whenever the signed-in user or their workspace changes.
  useEffect(() => {
    void refresh();
  }, [refresh, user?.id, user?.tenantSubdomain]);

  const entitlements = data?.entitlements ?? null;

  const hasFeature = useCallback(
    (feature: FeatureCode): boolean => {
      if (!entitlements) return true; // unknown → don't lock (backend enforces)
      if (!entitlements.hasSubscription) return true; // grandfathered
      return entitlements.features?.[feature] === true;
    },
    [entitlements],
  );

  const isSuspended = entitlements?.suspended === true;
  // A suspension stops writes even for a grandfathered (no-plan) workspace, so
  // every existing expiry lock engages; copy switches via `isSuspended`.
  const isActive =
    !entitlements || (!isSuspended && (!entitlements.hasSubscription || entitlements.active));

  const limitFor = useCallback(
    (resource: LimitedResource): number | null => {
      if (!entitlements) return null;
      if (resource === 'users') return entitlements.maxUsers;
      if (resource === 'devices') return entitlements.maxDevices;
      return entitlements.deviceModelLimit;
    },
    [entitlements],
  );

  const usageFor = useCallback(
    (resource: LimitedResource): number | null => (data?.usage ? data.usage[resource] : null),
    [data],
  );

  const limitReached = useCallback(
    (resource: LimitedResource): boolean => {
      const max = limitFor(resource);
      const used = usageFor(resource);
      if (max == null || used == null) return false; // unlimited / unknown
      return used >= max;
    },
    [limitFor, usageFor],
  );

  return (
    <EntitlementsContext.Provider
      value={{
        entitlements,
        usage: data?.usage ?? null,
        warnings: data?.warnings ?? [],
        nextPayment: data?.nextPayment ?? null,
        loading,
        loaded,
        hasFeature,
        isActive,
        isSuspended,
        limitReached,
        limitFor,
        usageFor,
        isPlatform: user?.scope === 'PLATFORM',
        refresh,
      }}
    >
      {children}
    </EntitlementsContext.Provider>
  );
}

/** Lock tooltip for a suspended workspace (pages use it instead of "expired"). */
export const SUSPENDED_LOCK_TITLE =
  'This workspace is suspended — changes are disabled until a platform administrator reactivates it';

/** Like `useEntitlements`, but null outside the provider (for shared components). */
export function useOptionalEntitlements(): EntitlementsContextValue | null {
  return useContext(EntitlementsContext);
}

export function useEntitlements(): EntitlementsContextValue {
  const ctx = useContext(EntitlementsContext);
  if (!ctx) throw new Error('useEntitlements must be used within EntitlementsProvider');
  return ctx;
}
