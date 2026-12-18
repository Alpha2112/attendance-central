'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Building2, Loader2, Save, CheckCircle2, AlertCircle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Can } from '@/components/can';

interface Profile {
  id: number;
  code: string;
  name: string;
  contactEmail: string | null;
  status: string;
  organizationCount: number;
}

export default function TenantProfilePage() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  const notify = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3500);
  };

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/tenant/profile', { cache: 'no-store' });
      if (res.ok) {
        const p = (await res.json()) as Profile;
        setProfile(p);
        setName(p.name ?? '');
        setContactEmail(p.contactEmail ?? '');
      }
    } catch {
      notify('Could not load your tenant profile', 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch('/api/tenant/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, contactEmail }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data?.error?.message || data?.message || 'Could not save', 'error');
        return;
      }
      setProfile(data as Profile);
      notify('Tenant profile updated.');
    } catch {
      notify('Could not save your changes', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
          <Building2 className="h-5 w-5 text-primary" /> Tenant Profile
        </h1>
        <p className="text-xs text-muted-foreground mt-0.5">
          Your organization&rsquo;s profile on Techive. Code and status are managed by the platform.
        </p>
      </div>

      <Card className="border-border/60 bg-card/60 backdrop-blur-md shadow-sm">
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm font-semibold">Workspace details</CardTitle>
          <CardDescription className="text-xs">
            Edit your display name and primary contact email.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-4 pt-2">
          {loading ? (
            <div className="py-10 text-center text-xs text-muted-foreground flex flex-col items-center gap-2">
              <Loader2 className="h-5 w-5 animate-spin text-primary" /> Loading…
            </div>
          ) : !profile ? (
            <p className="text-sm text-muted-foreground py-6 text-center">
              No tenant is associated with your account.
            </p>
          ) : (
            <form onSubmit={save} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Tenant code">
                  <Input value={profile.code} disabled className="font-mono text-xs" />
                </Field>
                <Field label="Status">
                  <div className="h-9 flex items-center">
                    <Badge
                      variant="outline"
                      className={`text-[10px] ${
                        profile.status === 'ACTIVE'
                          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                          : 'bg-muted text-muted-foreground border-border'
                      }`}
                    >
                      {profile.status}
                    </Badge>
                    <span className="ml-3 text-[11px] text-muted-foreground">
                      {profile.organizationCount} organization(s)
                    </span>
                  </div>
                </Field>
              </div>
              <Field label="Display name">
                <Input value={name} onChange={(e) => setName(e.target.value)} required />
              </Field>
              <Field label="Contact email">
                <Input
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  placeholder="billing@company.com"
                />
              </Field>
              <Can perm="organizations.edit">
                <div className="flex justify-end">
                  <Button type="submit" size="sm" disabled={saving} className="font-semibold">
                    {saving ? (
                      <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    Save changes
                  </Button>
                </div>
              </Can>
            </form>
          )}
        </CardContent>
      </Card>

      <SubscriptionCard />

      {toast && (
        <div
          className={`fixed top-5 right-5 z-50 px-4 py-3 rounded-lg shadow-2xl backdrop-blur-md flex items-center gap-2.5 text-xs font-medium border ${
            toast.type === 'success'
              ? 'bg-emerald-950/90 border-emerald-500/50 text-emerald-200'
              : 'bg-danger-950/90 border-danger-500/50 text-danger-200'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 text-danger-400 shrink-0" />
          )}
          {toast.text}
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-xs font-semibold text-foreground mb-1 block">{label}</label>
      {children}
    </div>
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function SubscriptionCard() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/subscriptions/me', { cache: 'no-store' });
        if (res.ok) setData(await res.json());
      } finally {
        setLoading(false);
      }
    })();
  }, []);
  if (loading) return null;
  const e = data?.entitlements;
  const u = data?.usage;
  const bar = (label: string, used: number, max: number | null) => {
    const pct = max == null || max === 0 ? 0 : Math.min(100, Math.round((used / max) * 100));
    const over = max != null && used >= max;
    return (
      <div className="py-1">
        <div className="flex justify-between text-[11px] mb-0.5">
          <span className="text-muted-foreground">{label}</span>
          <span className={over ? 'text-danger-500 font-semibold' : 'text-foreground'}>
            {used} / {max == null ? '∞' : max}
          </span>
        </div>
        <div className="h-1.5 rounded-full bg-muted overflow-hidden">
          <div
            className={`h-full ${over ? 'bg-danger-500' : pct >= 80 ? 'bg-amber-500' : 'bg-primary'}`}
            style={{ width: `${max == null ? 0 : pct}%` }}
          />
        </div>
      </div>
    );
  };

  return (
    <Card className="border-border/60 bg-card/60 backdrop-blur-md shadow-sm">
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-sm font-semibold">Subscription &amp; usage</CardTitle>
        <CardDescription className="text-xs">
          {e?.hasSubscription
            ? `${e.planName ?? e.planCode} · ${e.status}${e.currentPeriodEnd ? ` · renews ${new Date(e.currentPeriodEnd).toLocaleDateString()}` : ''}`
            : 'No plan assigned — unlimited access. Contact your platform administrator to choose a plan.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="p-4 pt-2 space-y-2">
        {(data?.warnings ?? []).length > 0 && (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2 space-y-1">
            {data.warnings.map((w: string, i: number) => (
              <p
                key={i}
                className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1"
              >
                <AlertCircle className="h-3 w-3 shrink-0" /> {w}
              </p>
            ))}
          </div>
        )}
        {u && (
          <div className="space-y-1">
            {bar('Users', u.users, e?.maxUsers)}
            {bar('Devices', u.devices, e?.maxDevices)}
            {bar('Device models', u.deviceModels, e?.deviceModelLimit)}
          </div>
        )}
        {e?.features && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {Object.entries(e.features).map(([k, on]) => (
              <span
                key={k}
                className={`text-[10px] px-1.5 py-0.5 rounded border ${on ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' : 'bg-muted text-muted-foreground border-border line-through opacity-60'}`}
              >
                {k}
              </span>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
/* eslint-enable @typescript-eslint/no-explicit-any */
