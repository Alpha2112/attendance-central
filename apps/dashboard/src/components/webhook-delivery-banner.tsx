'use client';

import Link from 'next/link';
import { AlertTriangle, ArrowUpRight, PauseCircle, ShieldAlert } from 'lucide-react';
import { useFeatureAccess } from '@/components/feature-gate';

/**
 * Explains that live webhook delivery is PAUSED for this workspace — the backend
 * dispatcher holds a tenant's events (they stay queued, nothing is lost) while
 * its subscription is expired or its plan lacks `webhooks`, and flushes the
 * backlog automatically once that changes. Renders nothing when delivery runs
 * (including grandfathered tenants with no subscription).
 */
export function WebhookDeliveryBanner() {
  const { blockedBy, override } = useFeatureAccess('webhooks');
  if (!blockedBy) return null;

  const why =
    blockedBy === 'suspended'
      ? 'the platform has suspended this workspace'
      : blockedBy === 'expired'
        ? 'the subscription has expired'
        : 'the current plan doesn’t include Webhook Integrations';

  if (override) {
    return (
      <div
        role="status"
        className="flex items-start gap-2 rounded-lg border border-violet-500/40 bg-violet-500/10 px-3.5 py-2.5 text-xs text-violet-700 dark:text-violet-300"
      >
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          <strong>Delivery paused for this tenant</strong> because {why}. New punches are queued,
          not lost, and deliver automatically once that changes. You can still manage these
          integrations as a platform admin — every override is recorded in the audit log.
        </span>
      </div>
    );
  }

  // Suspension uses the same urgent styling as expiry; only the remedy differs.
  const expired = blockedBy === 'expired' || blockedBy === 'suspended';
  return (
    <div
      role="status"
      className={`flex flex-col gap-2 rounded-lg border px-3.5 py-3 text-xs sm:flex-row sm:items-center sm:justify-between ${
        expired
          ? 'border-danger-500/40 bg-danger-500/10 text-danger-700 dark:text-danger-300'
          : 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
      }`}
    >
      <span className="flex items-start gap-2">
        {expired ? (
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        ) : (
          <PauseCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        )}
        <span>
          <strong>Webhook delivery is paused</strong> because {why}. Punches are still captured and
          queued — nothing is lost — and will be delivered automatically once{' '}
          {blockedBy === 'suspended'
            ? 'the workspace is reactivated (contact support)'
            : expired
              ? 'you renew'
              : 'you upgrade'}
          . You can still view, disable or delete integrations.
        </span>
      </span>
      {blockedBy !== 'suspended' && (
        <Link
          href="/billing"
          className="inline-flex shrink-0 items-center gap-1 self-start rounded-md bg-primary px-3 py-1.5 font-semibold text-primary-foreground hover:opacity-90 sm:self-auto"
        >
          {expired ? 'Renew subscription' : 'View plans'}
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}
