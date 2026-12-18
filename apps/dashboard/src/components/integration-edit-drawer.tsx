'use client';

/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useCallback, useEffect, useState } from 'react';
import { Pencil, X, AlertTriangle, Save, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/lib/auth';
import { DeviceMultiSelect } from '@/components/device-multi-select';

/** Device filter value (CSV) from the stored filterRules. */
function deviceCsvFrom(filterRules: any): string {
  const v = filterRules?.deviceCode;
  if (Array.isArray(v)) return v.join(',');
  return v == null ? '' : String(v);
}

/**
 * Wizard-style slide-over to edit an existing integration, in place (no route
 * change). Loads the integration + registry itself when opened; saves via
 * PUT /api/integrations/:id and calls onSaved. Shared by the integrations list
 * page and the integration details page.
 */
export function IntegrationEditDrawer({
  id,
  open,
  onClose,
  onSaved,
}: {
  id: number | null;
  open: boolean;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { user } = useAuth();
  const isPlatform = user?.scope === 'PLATFORM';
  // The tenant registry is platform-only (`tenants.view`); tenants skip the call.
  const canListTenants = !!user?.permissions?.includes('tenants.view');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [authType, setAuthType] = useState('ED25519');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [org, setOrg] = useState('');
  const [tenant, setTenant] = useState('');
  const [device, setDevice] = useState('');

  const [orgs, setOrgs] = useState<Array<{ code: string; name: string; tenantId: number | null }>>(
    [],
  );
  const [tenants, setTenants] = useState<Array<{ id: number; code: string; name: string }>>([]);
  const [devices, setDevices] = useState<Array<{ code: string; name: string }>>([]);

  const load = useCallback(async () => {
    if (id == null) return;
    setLoading(true);
    setErr(null);
    try {
      const [dRes, oRes, tRes, vRes] = await Promise.all([
        fetch(`/api/integrations/${id}`, { cache: 'no-store' }),
        fetch('/api/organizations', { cache: 'no-store' }),
        canListTenants ? fetch('/api/tenants', { cache: 'no-store' }) : Promise.resolve(null),
        fetch('/api/devices', { cache: 'no-store' }),
      ]);
      if (!dRes.ok) throw new Error('Could not load this integration.');
      const d = await dRes.json();
      setName(d.name ?? '');
      setAuthType(String(d.authType ?? 'ED25519'));
      setEndpointUrl(d.endpointUrl ?? '');
      setOrg(d.organizationId ?? '');
      setTenant(d.tenantId ?? '');
      setDevice(deviceCsvFrom(d.filterRules));
      if (oRes.ok) {
        const list = (await oRes.json()) as any[];
        if (Array.isArray(list))
          setOrgs(
            list.map((o) => ({
              code: String(o.code),
              name: String(o.name ?? o.code),
              tenantId: o.tenantId ?? null,
            })),
          );
      }
      if (tRes?.ok) {
        const list = (await tRes.json()) as any[];
        if (Array.isArray(list)) setTenants(list);
      }
      if (vRes.ok) {
        const list = (await vRes.json()) as any[];
        if (Array.isArray(list))
          setDevices(
            list
              .map((x) => ({
                code: String(x.device_code || x.deviceCode || ''),
                name: String(x.name ?? ''),
              }))
              .filter((x) => x.code),
          );
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load integration.');
    } finally {
      setLoading(false);
    }
  }, [id, canListTenants]);

  // (Re)load whenever the drawer opens for an integration.
  useEffect(() => {
    if (open && id != null) void load();
  }, [open, id, load]);

  // Escape to close + body scroll lock while open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, saving, onClose]);

  if (!open || id == null) return null;

  const selTenant = tenants.find((t) => t.code === tenant);
  const availableOrgs = selTenant ? orgs.filter((o) => o.tenantId === selTenant.id) : orgs;

  const save = async () => {
    if (!name.trim()) {
      setErr('Give the integration a name.');
      return;
    }
    if (endpointUrl.trim() && !/^https?:\/\/.+/i.test(endpointUrl.trim())) {
      setErr('Endpoint URL must be a valid http(s) URL.');
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      const res = await fetch(`/api/integrations/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          authType,
          endpointUrl: endpointUrl.trim(),
          organizationId: org,
          tenantId: tenant,
          deviceCode: device,
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d?.error?.message || d?.message || 'Failed to save changes.');
      }
      onSaved?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to save changes.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={() => !saving && onClose()}
        aria-hidden
      />
      <div
        role="dialog"
        aria-modal="true"
        className="relative flex h-full w-full max-w-lg animate-in slide-in-from-right-[100%] flex-col border-l border-border bg-card shadow-2xl duration-300"
      >
        <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 p-4">
          <div className="flex items-center gap-2.5">
            <div className="rounded-lg border border-primary/20 bg-primary/10 p-2 text-primary">
              <Pencil className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-foreground">Edit integration</h2>
              <p className="text-[11px] text-muted-foreground">
                Changing the signing mode requires re-registering on the receiver.
              </p>
            </div>
          </div>
          <button
            onClick={() => !saving && onClose()}
            className="rounded-md p-1 text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {loading ? (
          <div className="flex flex-1 items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </div>
        ) : (
          <div className="flex-1 space-y-5 overflow-y-auto p-5">
            {err && (
              <div className="flex items-start gap-2 rounded-lg border border-danger-500/30 bg-danger-500/10 px-3 py-2 text-xs text-danger-600 dark:text-danger-400">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {err}
              </div>
            )}

            <Section title="Identity">
              <Field label="Integration name">
                <Input value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Signing mode">
                <select
                  value={authType}
                  onChange={(e) => setAuthType(e.target.value)}
                  className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                >
                  <option value="ED25519">Ed25519 (public / private key)</option>
                  <option value="HMAC_SHA256">HMAC-SHA256 (shared secret)</option>
                  <option value="NONE">None</option>
                </select>
              </Field>
            </Section>

            <Section title="Delivery">
              <Field label="Endpoint URL">
                <Input
                  value={endpointUrl}
                  onChange={(e) => setEndpointUrl(e.target.value)}
                  placeholder="http://acme-corp.localhost:8000/api/v1/webhooks/<token>/attendance"
                />
              </Field>
            </Section>

            <Section title="Routing (optional)">
              {isPlatform && (
                <Field label="Tenant">
                  <select
                    value={tenant}
                    onChange={(e) => {
                      const code = e.target.value;
                      const t = tenants.find((x) => x.code === code);
                      const keepOrg =
                        !org || !t || orgs.some((o) => o.code === org && o.tenantId === t.id);
                      setTenant(code);
                      if (!keepOrg) setOrg('');
                    }}
                    className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                  >
                    <option value="">— None —</option>
                    {tenants.map((t) => (
                      <option key={t.id} value={t.code}>
                        {t.name} ({t.code})
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <Field label="Organization">
                <select
                  value={org}
                  onChange={(e) => setOrg(e.target.value)}
                  className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                >
                  <option value="">— Event organization —</option>
                  {org && !orgs.some((o) => o.code === org) && (
                    <option value={org}>{org} (unregistered)</option>
                  )}
                  {availableOrgs.map((o) => (
                    <option key={o.code} value={o.code}>
                      {o.name} ({o.code})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Device filter">
                <DeviceMultiSelect devices={devices} value={device} onChange={setDevice} />
                <p className="mt-1 text-[10px] text-muted-foreground">
                  Only deliver punches from the selected device(s). Leave empty for all devices.
                </p>
              </Field>
            </Section>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-border/60 bg-muted/20 p-3">
          <Button size="sm" variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button size="sm" onClick={save} disabled={saving || loading} className="font-semibold">
            {saving ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="mr-1.5 h-3.5 w-3.5" />
            )}
            Save changes
          </Button>
        </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      {children}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="mb-1 block text-xs font-semibold text-foreground">{label}</label>
      {children}
    </div>
  );
}
