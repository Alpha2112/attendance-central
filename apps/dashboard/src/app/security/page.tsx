'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, KeyRound, Loader2, RotateCcw, ShieldAlert, Users } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatTile } from '@/components/stat-tile';
import { useAuth } from '@/lib/auth';

type Policy = 'OFF' | 'ADMINS' | 'ALL';
interface Member {
  id: number;
  email: string;
  fullName: string;
  status: string;
  isAdmin: boolean;
  mfaEnabled: boolean;
  required: boolean;
}
interface WorkspaceSecurity {
  tenantName: string;
  policy: Policy;
  actorVerified: boolean;
  stats: { members: number; enabled: number; requiredNotSetUp: number };
  members: Member[];
}

const POLICIES: Array<{ value: Policy; title: string; body: string }> = [
  {
    value: 'OFF',
    title: 'Optional',
    body: 'Members choose for themselves (My account → Two-step sign-in).',
  },
  {
    value: 'ADMINS',
    title: 'Required for administrators',
    body: 'Anyone who can manage users, roles, billing or security must use it.',
  },
  {
    value: 'ALL',
    title: 'Required for everyone',
    body: 'Every member of this workspace must use it.',
  },
];

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || 'Something went wrong. Please try again.');
  return data as T;
}

/**
 * Workspace Security: who must use two-step sign-in, who has it set up, and
 * resetting a member who lost their phone. Changing the policy needs
 * security.edit_policy, resetting a member security.reset_mfa; both need the
 * admin's own two-step-verified session; all are audited.
 */
export default function SecurityPage() {
  const { user, can } = useAuth();
  const editPolicy = can('security.edit_policy');
  const resetMfa = can('security.reset_mfa');
  const manage = editPolicy || resetMfa;
  const [data, setData] = useState<WorkspaceSecurity | null>(null);
  const [choice, setChoice] = useState<Policy>('OFF');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [resetFor, setResetFor] = useState<Member | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      const d = await call<WorkspaceSecurity>('/api/security/mfa');
      setData(d);
      setChoice(d.policy);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load security settings.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const savePolicy = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const d = await call<WorkspaceSecurity>('/api/security/mfa/policy', 'PUT', {
        policy: choice,
      });
      setData(d);
      setNotice(
        choice === 'OFF'
          ? 'Two-step sign-in is now optional.'
          : 'Saved. Members it applies to will set it up at their next sign-in.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  const doReset = async () => {
    if (!resetFor) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await call(`/api/security/mfa/users/${resetFor.id}/reset`, 'POST', { reason });
      setNotice(
        `Two-step sign-in reset for ${resetFor.fullName}. They were signed out everywhere and emailed.`,
      );
      setResetFor(null);
      setReason('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reset.');
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <div className="flex justify-center py-16">
        {error ? (
          <p className="text-sm text-red-500">{error}</p>
        ) : (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        )}
      </div>
    );
  }

  const stepUpNeeded = manage && !data.actorVerified;

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
          <KeyRound className="h-5 w-5" /> Security
        </h1>
        <p className="text-xs text-muted-foreground">
          Two-step sign-in for {data.tenantName}: a code from an authenticator app in addition to
          the password.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <StatTile title="Members" value={String(data.stats.members)} icon={Users} />
        <StatTile title="Two-step on" value={String(data.stats.enabled)} icon={CheckCircle2} />
        <StatTile
          title="Required, not set up yet"
          value={String(data.stats.requiredNotSetUp)}
          icon={ShieldAlert}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Who must use two-step sign-in</CardTitle>
          <CardDescription className="text-xs">
            Applies at each member’s next sign-in; anyone it covers who has not set it up yet will
            be asked to do so then. Platform administrators always follow the platform rule.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {stepUpNeeded && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-400">
              To change these settings, first{' '}
              <Link href="/account/security" className="underline font-semibold">
                turn on two-step sign-in for your own account
              </Link>{' '}
              and sign in with it.
            </div>
          )}
          <div className="grid gap-2">
            {POLICIES.map((p) => (
              <label
                key={p.value}
                className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-xs ${
                  choice === p.value ? 'border-primary bg-primary/5' : 'border-border'
                } ${!editPolicy || stepUpNeeded ? 'cursor-not-allowed opacity-70' : ''}`}
              >
                <input
                  type="radio"
                  name="policy"
                  className="mt-0.5"
                  checked={choice === p.value}
                  disabled={!editPolicy || stepUpNeeded || busy}
                  onChange={() => setChoice(p.value)}
                />
                <span>
                  <span className="font-semibold text-foreground">{p.title}</span>
                  {data.policy === p.value && (
                    <Badge variant="outline" className="ml-2 text-[10px]">
                      Current
                    </Badge>
                  )}
                  <span className="block text-muted-foreground">{p.body}</span>
                </span>
              </label>
            ))}
          </div>
          {editPolicy && (
            <Button
              size="sm"
              disabled={busy || stepUpNeeded || choice === data.policy}
              onClick={() => void savePolicy()}
            >
              {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Save policy
            </Button>
          )}
          {notice && <p className="text-xs text-emerald-600">{notice}</p>}
          {error && <p className="text-xs text-red-500">{error}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Members</CardTitle>
          <CardDescription className="text-xs">
            Reset a member’s two-step sign-in only after confirming who they are (for example by
            phone) — they lost their phone and their recovery codes. They are signed out everywhere
            and set it up again.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {resetFor && (
            <div className="space-y-2 rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-xs">
              <p className="font-semibold text-foreground">
                Reset two-step sign-in for {resetFor.fullName} ({resetFor.email})?
              </p>
              <Input
                placeholder="Reason (recorded in the audit log), e.g. lost phone, identity confirmed by call"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                autoFocus
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy || reason.trim().length < 5}
                  onClick={() => void doReset()}
                >
                  {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                  Reset and sign out
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setResetFor(null);
                    setReason('');
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="py-2 pr-3 font-medium">Member</th>
                  <th className="py-2 pr-3 font-medium">Role</th>
                  <th className="py-2 pr-3 font-medium">Two-step sign-in</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {data.members.map((m) => (
                  <tr key={m.id} className="border-b border-border/50">
                    <td className="py-2 pr-3">
                      <p className="font-medium text-foreground">{m.fullName}</p>
                      <p className="text-muted-foreground">{m.email}</p>
                    </td>
                    <td className="py-2 pr-3 text-muted-foreground">
                      {m.isAdmin ? 'Administrator' : 'Member'}
                    </td>
                    <td className="py-2 pr-3">
                      {m.mfaEnabled ? (
                        <Badge variant="success">On</Badge>
                      ) : m.required ? (
                        <Badge variant="warning">Required — not set up</Badge>
                      ) : (
                        <Badge variant="secondary">Off</Badge>
                      )}
                    </td>
                    <td className="py-2 text-right">
                      {resetMfa && m.mfaEnabled && m.id !== user?.id && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={stepUpNeeded}
                          onClick={() => {
                            setResetFor(m);
                            setReason('');
                          }}
                        >
                          <RotateCcw className="h-3.5 w-3.5 mr-1" /> Reset
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
                {data.members.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-4 text-center text-muted-foreground">
                      No members yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
