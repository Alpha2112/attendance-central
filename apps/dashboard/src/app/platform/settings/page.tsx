'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Settings as SettingsIcon, RefreshCw, Save, CheckCircle2, AlertCircle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PlatformMfaCard } from '@/components/platform-mfa-card';

interface SettingItem {
  key: string;
  value: unknown;
  type: 'boolean' | 'number' | 'string';
  description: string | null;
  updatedAt: string | null;
}

const LABELS: Record<string, string> = {
  public_registration_enabled: 'Public registration',
  default_trial_days: 'Default trial length (days)',
  maintenance_banner_enabled: 'Maintenance banner',
  maintenance_message: 'Maintenance message',
};

export default function PlatformSettingsPage() {
  const [items, setItems] = useState<SettingItem[]>([]);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const notify = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3500);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/platform/settings', { cache: 'no-store' });
      if (!res.ok)
        throw new Error(
          (await res.json().catch(() => ({})))?.error?.message || 'Failed to load settings.',
        );
      const d = (await res.json()) as { items: SettingItem[] };
      setItems(d.items);
      setDraft(Object.fromEntries(d.items.map((i) => [i.key, i.value])));
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Failed to load settings.', 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = items.some((i) => JSON.stringify(draft[i.key]) !== JSON.stringify(i.value));

  const save = async () => {
    setSaving(true);
    try {
      const changed: Record<string, unknown> = {};
      for (const i of items) {
        if (JSON.stringify(draft[i.key]) !== JSON.stringify(i.value)) changed[i.key] = draft[i.key];
      }
      const res = await fetch('/api/platform/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: changed }),
      });
      if (!res.ok)
        throw new Error((await res.json().catch(() => ({})))?.error?.message || 'Failed to save.');
      const d = (await res.json()) as { items: SettingItem[] };
      setItems(d.items);
      setDraft(Object.fromEntries(d.items.map((i) => [i.key, i.value])));
      notify('Settings saved.');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Failed to save.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <SettingsIcon className="h-5 w-5 text-slate-500" />
            Platform Configuration
          </h1>
          <p className="text-sm text-muted-foreground">
            Global toggles that apply to every tenant.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Reload
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Settings</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          {items.map((item) => (
            <div
              key={item.key}
              className="flex items-start justify-between gap-4 border-b border-border/60 pb-5 last:border-0 last:pb-0"
            >
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">
                  {LABELS[item.key] ?? item.key}
                </div>
                {item.description && (
                  <div className="text-xs text-muted-foreground mt-0.5">{item.description}</div>
                )}
                <div className="text-[10px] font-mono text-muted-foreground/70 mt-1">
                  {item.key}
                </div>
              </div>
              <div className="shrink-0">
                {item.type === 'boolean' ? (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(draft[item.key])}
                    onClick={() => setDraft((d) => ({ ...d, [item.key]: !d[item.key] }))}
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                      draft[item.key] ? 'bg-emerald-500' : 'bg-muted'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                        draft[item.key] ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                ) : item.type === 'number' ? (
                  <Input
                    type="number"
                    className="w-28"
                    value={String(draft[item.key] ?? '')}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, [item.key]: Number(e.target.value) }))
                    }
                  />
                ) : (
                  <Input
                    className="w-64"
                    value={String(draft[item.key] ?? '')}
                    onChange={(e) => setDraft((d) => ({ ...d, [item.key]: e.target.value }))}
                  />
                )}
              </div>
            </div>
          ))}
          {items.length === 0 && !loading && (
            <div className="text-sm text-muted-foreground">No settings available.</div>
          )}
        </CardContent>
      </Card>

      <div className="flex items-center justify-end gap-3">
        {dirty && (
          <span className="text-xs text-amber-600 dark:text-amber-400">Unsaved changes</span>
        )}
        <Button onClick={() => void save()} disabled={!dirty || saving}>
          <Save className="h-4 w-4 mr-1.5" />
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
      </div>

      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm shadow-lg ${
            toast.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-danger-500/30 bg-danger-500/10 text-danger-700 dark:text-danger-300'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4" />
          ) : (
            <AlertCircle className="h-4 w-4" />
          )}
          {toast.text}
        </div>
      )}
      <PlatformMfaCard />
    </div>
  );
}
