'use client';

import React from 'react';
import Link from 'next/link';
import { Lock, AlertTriangle, ArrowUpRight, ShieldAlert } from 'lucide-react';
import {
  useEntitlements,
  useOptionalEntitlements,
  FEATURE_CODES,
  type FeatureCode,
} from '@/lib/entitlements';
import { cn } from '@/lib/utils';

/** Human labels for the enforceable features (used in lock tooltips / notices). */
export const FEATURE_META: Record<FeatureCode, { label: string }> = {
  manual_sync: { label: 'Manual Sync' },
  bulk_import: { label: 'Bulk Import' },
  webhooks: { label: 'Webhook Integrations' },
  punch_log_recovery: { label: 'Punch Log Recovery' },
  export: { label: 'Data Export' },
};

/** Where a tenant goes to change their plan. */
const UPGRADE_HREF = '/billing';

const TOOLTIP_CLS =
  'pointer-events-none absolute left-1/2 bottom-full z-[70] mb-1.5 w-56 -translate-x-1/2 rounded-md border border-border bg-card px-2.5 py-1.5 text-[11px] leading-snug text-foreground opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100';

/**
 * Small badge to append to a nav item or control whose feature is not in the
 * tenant's plan. Visibility is kept (product decision: lock, don't hide); the
 * backend remains the real gate. For a platform admin the backend permits the
 * action as an audited override, so an "override" shield is shown instead of a
 * lock. Renders nothing while entitlements are unknown or the feature IS in plan.
 */
export function FeatureLock({
  feature,
  className = '',
}: {
  feature: FeatureCode;
  className?: string;
}) {
  const { hasFeature, loaded, isPlatform } = useEntitlements();
  if (!loaded || hasFeature(feature)) return null;
  const label = FEATURE_META[feature]?.label ?? feature;
  return (
    <span
      className={cn('relative inline-flex items-center group align-middle', className)}
      aria-label={
        isPlatform
          ? `${label} is not in this tenant's plan — admin override`
          : `${label} is not in your plan`
      }
      tabIndex={0}
    >
      {isPlatform ? (
        <ShieldAlert className="h-3 w-3 text-violet-500" aria-hidden="true" />
      ) : (
        <Lock className="h-3 w-3 text-muted-foreground/80" aria-hidden="true" />
      )}
      <span role="tooltip" className={TOOLTIP_CLS}>
        {isPlatform
          ? `${label} isn’t in this tenant’s plan. You can still use it as a platform admin — the override is audited.`
          : `${label} isn’t included in your current plan. Upgrade to unlock it.`}
      </span>
    </span>
  );
}

export type NoticeKind = 'feature' | 'expired' | 'limit' | 'suspended';

/** Why a tenant can't use something right now (suspension outranks expiry). */
export type BlockReason = 'suspended' | 'expired' | 'feature';

const SUSPENDED_BODY =
  'A platform administrator has suspended this workspace. Your existing data stays available to view, but changes and webhook delivery are paused until it is reactivated — contact support. Payments and activation codes cannot lift a suspension.';

/**
 * A full-width card explaining why something is unavailable and what to do
 * about it — the standard restriction surface for pages and blocked actions.
 * Distinguishes a missing feature, an expired subscription and a usage limit so
 * the message never reads as a generic auth error.
 */
export function RestrictionNotice({
  kind,
  feature,
  message,
  className = '',
}: {
  kind: NoticeKind;
  feature?: FeatureCode;
  /** Override the default copy (e.g. the server's own message). */
  message?: string;
  className?: string;
}) {
  const featureLabel = feature ? (FEATURE_META[feature]?.label ?? feature) : undefined;
  // Pages lock on `!isActive` and pass kind "expired"; a suspended workspace is
  // also inactive, so show the suspension (and drop expiry-specific copy).
  const ent = useOptionalEntitlements();
  if (kind === 'expired' && ent?.isSuspended) {
    kind = 'suspended';
    message = undefined;
  }

  if (kind === 'suspended') {
    return (
      <div
        className={cn('rounded-xl border border-danger-500/40 bg-card p-6 text-center', className)}
        role="status"
      >
        <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-muted/60">
          <ShieldAlert className="h-5 w-5 text-danger-500" aria-hidden="true" />
        </div>
        <h3 className="text-sm font-semibold text-foreground">This workspace is suspended</h3>
        <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
          {message ?? SUSPENDED_BODY}
        </p>
      </div>
    );
  }

  const title =
    kind === 'expired'
      ? 'Your subscription has expired'
      : kind === 'limit'
        ? 'Plan limit reached'
        : `${featureLabel ?? 'This feature'} isn’t in your plan`;

  const body =
    message ??
    (kind === 'expired'
      ? 'Your subscription has expired. Please renew your plan to continue using this feature. Your existing data stays available to view.'
      : kind === 'limit'
        ? 'You have reached a limit of your current subscription plan. Upgrade to raise it.'
        : 'This feature is not included in your current subscription plan.');

  const ctaLabel = kind === 'expired' ? 'Renew subscription' : 'View plans & upgrade';

  return (
    <div
      className={cn(
        'rounded-xl border bg-card p-6 text-center',
        kind === 'expired' ? 'border-danger-500/40' : 'border-amber-500/40',
        className,
      )}
      role="status"
    >
      <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-muted/60">
        {kind === 'expired' ? (
          <AlertTriangle className="h-5 w-5 text-danger-500" aria-hidden="true" />
        ) : (
          <Lock className="h-5 w-5 text-amber-500" aria-hidden="true" />
        )}
      </div>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">{body}</p>
      <Link
        href={UPGRADE_HREF}
        className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90"
      >
        {ctaLabel}
        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
      </Link>
    </div>
  );
}

/**
 * Slim banner shown to a platform admin above a feature the current workspace
 * tenant is not entitled to. The backend allows the action but writes a
 * SUBSCRIPTION_OVERRIDE audit entry — this makes that explicit in the UI.
 */
export function AdminOverrideNotice({
  feature,
  reason,
}: {
  feature: FeatureCode;
  reason: BlockReason;
}) {
  const label = FEATURE_META[feature]?.label ?? feature;
  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-violet-500/40 bg-violet-500/10 px-3.5 py-2.5 text-xs text-violet-700 dark:text-violet-300"
      role="status"
    >
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>
        <strong>Admin override.</strong>{' '}
        {reason === 'suspended'
          ? `This workspace is suspended, so the tenant can’t use ${label} itself.`
          : reason === 'expired'
            ? `This tenant’s subscription has expired, so it can’t use ${label} itself.`
            : `${label} isn’t in this tenant’s plan.`}{' '}
        You can still use it as a platform admin — every action is recorded in the audit log.
      </span>
    </div>
  );
}

/**
 * Conditional wrapper for whole pages/sections that need a paid feature.
 * Blocked when the feature isn't in the plan OR the subscription has expired
 * (the backend blocks both). Tenants see a `RestrictionNotice` (or `fallback`);
 * platform admins see the content with an `AdminOverrideNotice` (the backend
 * allows + audits it). Before entitlements load, children render (no flash;
 * the backend still enforces).
 */
export function FeatureGate({
  feature,
  children,
  fallback,
}: {
  feature: FeatureCode;
  children: React.ReactNode;
  fallback?: React.ReactNode;
}) {
  const { hasFeature, isActive, isSuspended, loaded, isPlatform } = useEntitlements();
  if (!loaded) return <>{children}</>;
  const blockedBy: BlockReason | null = isSuspended
    ? 'suspended'
    : !isActive
      ? 'expired'
      : !hasFeature(feature)
        ? 'feature'
        : null;
  if (!blockedBy) return <>{children}</>;
  if (isPlatform) {
    return (
      <div className="space-y-4">
        <AdminOverrideNotice feature={feature} reason={blockedBy} />
        {children}
      </div>
    );
  }
  return <>{fallback ?? <RestrictionNotice kind={blockedBy} feature={feature} />}</>;
}

/**
 * Per-feature access state for gating individual controls (buttons, actions):
 *  - `blockedBy`: why the tenant can't use it ('expired' | 'feature'), or null;
 *  - `restricted`: true when the CURRENT user is blocked (a tenant) → disable/lock;
 *  - `override`: true when a platform admin may still act (audited by the backend).
 * Until entitlements load nothing is restricted (the backend still enforces).
 */
export function useFeatureAccess(feature: FeatureCode): {
  blockedBy: BlockReason | null;
  restricted: boolean;
  override: boolean;
  /** Short reason for a disabled control's tooltip. */
  reason: string;
} {
  const { hasFeature, isActive, isSuspended, loaded, isPlatform } = useEntitlements();
  const blockedBy: BlockReason | null = !loaded
    ? null
    : isSuspended
      ? 'suspended'
      : !isActive
        ? 'expired'
        : !hasFeature(feature)
          ? 'feature'
          : null;
  const label = FEATURE_META[feature]?.label ?? feature;
  return {
    blockedBy,
    restricted: blockedBy != null && !isPlatform,
    override: blockedBy != null && isPlatform,
    reason:
      blockedBy === 'suspended'
        ? 'This workspace is suspended — contact support to have it reactivated.'
        : blockedBy === 'expired'
          ? 'Your subscription has expired — renew to use this.'
          : blockedBy === 'feature'
            ? `${label} isn’t in your plan — upgrade to use this.`
            : '',
  };
}

/** A subscription restriction decoded from an API error body. */
export interface Restriction {
  kind: NoticeKind;
  feature?: FeatureCode;
  message: string;
}

/**
 * Decodes the API's machine-readable entitlement 403 (`error.code`, set by the
 * backend's ENTITLEMENT_ERROR) into a `Restriction`, so a page can render the
 * right `RestrictionNotice` instead of a raw error string. Returns null for any
 * other error (permission, validation, network…), which callers show as before.
 */
export function restrictionFromError(body: unknown): Restriction | null {
  const err = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)
    ?.error;
  const code = err?.code;
  const message = err?.message || 'This action is not available on your current plan.';
  switch (code) {
    case 'SUBSCRIPTION_EXPIRED':
      return { kind: 'expired', message };
    case 'WORKSPACE_SUSPENDED':
      return { kind: 'suspended', message };
    case 'FEATURE_NOT_IN_PLAN': {
      const f = (err?.details as { feature?: string } | undefined)?.feature;
      const feature = (FEATURE_CODES as readonly string[]).includes(f ?? '')
        ? (f as FeatureCode)
        : undefined;
      return { kind: 'feature', feature, message };
    }
    case 'USER_LIMIT_REACHED':
    case 'DEVICE_LIMIT_REACHED':
    case 'DEVICE_MODEL_LIMIT_REACHED':
    case 'VENDOR_NOT_ALLOWED':
      return { kind: 'limit', message };
    default:
      return null;
  }
}
