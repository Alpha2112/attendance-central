'use client';

/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  ShieldCheck,
  Link2,
  Zap,
  CheckCircle2,
  AlertTriangle,
  Circle,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DeviceMultiSelect } from '@/components/device-multi-select';
import { copyText } from '@/lib/clipboard';
import { useAuth } from '@/lib/auth';
import { FeatureGate, restrictionFromError } from '@/components/feature-gate';

/* ------------------------------------------------------------------ helpers */

const STEPS = [
  { key: 'create', label: 'Create integration', hint: 'Sender' },
  { key: 'register', label: 'Register on receiver', hint: 'Receiver' },
  { key: 'configure', label: 'Configure endpoint', hint: 'Sender' },
  { key: 'verify', label: 'Verify connection', hint: 'Both' },
  { key: 'activate', label: 'Activate', hint: 'Live' },
];

/** Map the backend setup lifecycle to a wizard step index (resumable). */
function stepFromStatus(s?: string): number {
  switch ((s ?? '').toUpperCase()) {
    case 'AWAITING_RECEIVER_REGISTRATION':
      return 1;
    case 'RECEIVER_REGISTERED':
    case 'AWAITING_ENDPOINT_CONFIGURATION':
      return 2;
    case 'CONFIGURED':
    case 'VERIFYING':
      return 3;
    case 'ACTIVE':
      return 4;
    default:
      return 0;
  }
}

/** Short SHA-256 fingerprint of the raw Ed25519 public key (colon-grouped hex). */
async function fingerprintOf(base64?: string | null): Promise<string | null> {
  if (!base64) return null;
  try {
    const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const digest = await crypto.subtle.digest('SHA-256', raw);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return (hex.slice(0, 32).match(/.{2}/g) ?? []).join(':').toUpperCase();
  } catch {
    return base64.slice(0, 24);
  }
}

function CopyBtn({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        if (await copyText(value)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }
      }}
      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium hover:bg-muted/50 transition-colors"
    >
      {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
      {copied ? 'Copied' : label}
    </button>
  );
}

/* -------------------------------------------------------------------- page */

/**
 * The whole guided setup configures live delivery, so it needs the `webhooks`
 * plan feature on an unexpired subscription (the API enforces the same). Tenants
 * without it see the upgrade/renew notice; platform admins see an audited-override
 * banner above the wizard.
 */
export default function IntegrationSetupPage() {
  // The route only needs `integrations.view`; the wizard itself creates
  // (`integrations.create`) or continues an existing receiver (`integrations.edit`).
  const { can } = useAuth();
  const [isContinue, setIsContinue] = useState<boolean | null>(null);
  useEffect(() => {
    setIsContinue(new URLSearchParams(window.location.search).has('id'));
  }, []);
  if (isContinue === null) return null;
  const needed = isContinue ? 'integrations.edit' : 'integrations.create';
  if (!can(needed)) {
    return (
      <div className="mx-auto mt-16 max-w-md space-y-3 rounded-xl border border-border bg-card p-6 text-center">
        <h2 className="text-sm font-semibold text-foreground">You can’t run this setup</h2>
        <p className="text-xs text-muted-foreground">
          {isContinue ? 'Continuing an integration setup' : 'Registering an integration'} needs the{' '}
          <strong>{isContinue ? 'Edit Integration' : 'Create Integration'}</strong> permission — ask
          a workspace admin.
        </p>
        <Link href="/integrations" className="inline-block text-xs underline">
          Back to integrations
        </Link>
      </div>
    );
  }
  return (
    <FeatureGate feature="webhooks">
      <IntegrationSetupWizard />
    </FeatureGate>
  );
}

function IntegrationSetupWizard() {
  const [id, setId] = useState<number | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);

  // Step-local inputs
  const [name, setName] = useState('');
  const [authType, setAuthType] = useState<'ED25519' | 'HMAC_SHA256'>('ED25519');
  const [revealSecret, setRevealSecret] = useState(false);
  const [receiverBase, setReceiverBase] = useState('');
  const [endpointInput, setEndpointInput] = useState('');
  // Optional routing config (Organization tag + Device filter)
  const [organizationId, setOrganizationId] = useState('');
  const [deviceCode, setDeviceCode] = useState('');
  const [orgs, setOrgs] = useState<Array<{ code: string; name: string }>>([]);
  const [devices, setDevices] = useState<Array<{ code: string; name: string }>>([]);
  const [verifyResult, setVerifyResult] = useState<{
    success: boolean;
    httpStatus: number | null;
    latencyMs: number;
    error?: string | null;
    response?: string;
  } | null>(null);

  const step = detail ? stepFromStatus(detail.setupStatus) : 0;

  /* --- load / resume ------------------------------------------------------ */
  const load = useCallback(async (iid: number) => {
    try {
      const res = await fetch(`/api/integrations/${iid}`, { cache: 'no-store' });
      if (!res.ok) throw new Error('Could not load this integration.');
      const d = await res.json();
      setDetail(d);
      setEndpointInput(
        (prev) => prev || (isPlaceholderEndpoint(d.endpointUrl) ? '' : d.endpointUrl),
      );
      setFingerprint(await fingerprintOf(d?.signing?.publicKeyBase64));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load integration.');
    }
  }, []);

  useEffect(() => {
    const qp = new URLSearchParams(window.location.search).get('id');
    const saved = localStorage.getItem('integrationSetup.receiverBase');
    if (saved) setReceiverBase(saved);
    (async () => {
      if (qp && /^\d+$/.test(qp)) {
        setId(Number(qp));
        await load(Number(qp));
      }
      setLoading(false);
    })();
  }, [load]);

  // Registered organizations + devices for the optional routing fields (Step 1).
  useEffect(() => {
    (async () => {
      try {
        const [oRes, dRes] = await Promise.all([
          fetch('/api/organizations', { cache: 'no-store' }),
          fetch('/api/devices', { cache: 'no-store' }),
        ]);
        if (oRes.ok) {
          const list = (await oRes.json()) as any[];
          if (Array.isArray(list)) {
            setOrgs(list.map((o) => ({ code: String(o.code), name: String(o.name ?? o.code) })));
          }
        }
        if (dRes.ok) {
          const list = (await dRes.json()) as any[];
          if (Array.isArray(list)) {
            setDevices(
              list
                .map((d) => ({
                  code: String(d.device_code || d.deviceCode || ''),
                  name: String(d.name ?? ''),
                }))
                .filter((x) => x.code),
            );
          }
        }
      } catch {
        /* keep empty — fields just show no options */
      }
    })();
  }, []);

  const setUrlId = (iid: number) => {
    const url = new URL(window.location.href);
    url.searchParams.set('id', String(iid));
    window.history.replaceState({}, '', url.toString());
  };

  /* --- actions ------------------------------------------------------------ */
  const createIntegration = async () => {
    if (!name.trim()) {
      setError('Give the integration a name first.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/integrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          authType,
          endpointUrl: '', // configured later, in step 3
          status: 'PENDING', // not delivered to until activated
          setupStatus: 'AWAITING_RECEIVER_REGISTRATION',
          ...(organizationId ? { organizationId } : {}),
          ...(deviceCode ? { deviceCode } : {}),
        }),
      });
      const d = await res.json();
      if (!res.ok)
        throw new Error(d?.error?.message || d?.message || 'Failed to create integration.');
      setId(d.id);
      setDetail(d);
      setFingerprint(await fingerprintOf(d?.signing?.publicKeyBase64));
      setUrlId(d.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create integration.');
    } finally {
      setBusy(false);
    }
  };

  const advance = async (to: string) => {
    if (id == null) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/integrations/${id}/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d?.error?.message || d?.message || 'Could not advance setup.');
      setDetail(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not advance setup.');
    } finally {
      setBusy(false);
    }
  };

  const saveEndpoint = async () => {
    if (id == null) return;
    const url = endpointInput.trim();
    if (!/^https?:\/\/.+/i.test(url)) {
      setError('Paste the receiver delivery URL (http/https) first.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/integrations/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpointUrl: url }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d?.error?.message || d?.message || 'Failed to save the endpoint.');
      }
      await advance('CONFIGURED');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save the endpoint.');
      setBusy(false);
    }
  };

  const verify = async () => {
    if (id == null) return;
    setBusy(true);
    setError(null);
    setVerifyResult(null);
    try {
      await advance('VERIFYING');
      const res = await fetch(`/api/integrations/${id}/test`, { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Plan restriction / permission error — not a delivery result (and its
        // `error` is an object, never render it raw).
        throw new Error(
          restrictionFromError(d)?.message ||
            d?.error?.message ||
            d?.message ||
            `Verification failed (HTTP ${res.status}).`,
        );
      }
      const ok = Boolean(d.success) && d.httpStatus >= 200 && d.httpStatus < 300;
      setVerifyResult({
        success: ok,
        httpStatus: d.httpStatus ?? null,
        latencyMs: d.latencyMs ?? 0,
        error: d.error,
        response:
          typeof d.responseExcerpt === 'string' ? d.responseExcerpt.slice(0, 200) : undefined,
      });
      if (ok) await advance('ACTIVE');
    } catch (e) {
      setVerifyResult({
        success: false,
        httpStatus: null,
        latencyMs: 0,
        error: e instanceof Error ? e.message : 'Verification failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const onReceiverBaseChange = (v: string) => {
    setReceiverBase(v);
    try {
      localStorage.setItem('integrationSetup.receiverBase', v);
    } catch {
      /* ignore */
    }
  };

  /* --- render ------------------------------------------------------------- */
  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 p-16 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading setup…
      </div>
    );
  }

  const pub = detail?.signing?.publicKeyPem as string | undefined;
  const isEd = (detail?.signing?.mode ?? 'ASYMMETRIC') !== 'HMAC';
  const hmacSecret = detail?.signing?.signingKey as string | undefined;
  const algoLabel = isEd ? 'Ed25519' : 'HMAC-SHA256';
  const receiverUrl = receiverBase.trim().replace(/\/+$/, '');

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-16">
      {/* Header */}
      <div className="space-y-2 border-b border-border pb-4">
        <Link
          href="/integrations"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Integrations
        </Link>
        <h1 className="flex items-center gap-2 text-xl font-bold text-foreground">
          <Sparkles className="h-5 w-5 text-primary" /> Guided integration setup
        </h1>
        <p className="text-xs text-muted-foreground">
          Connect this sender to a receiver step by step. Your progress is saved — you can leave and
          return to this page any time.
        </p>
      </div>

      <div className="grid gap-6 md:grid-cols-[220px_1fr]">
        {/* Stepper rail */}
        <ol className="space-y-1">
          {STEPS.map((s, i) => {
            // Once live (ACTIVE) every step — including Activate itself — is complete.
            const live = String(detail?.setupStatus ?? '').toUpperCase() === 'ACTIVE';
            const state = live || i < step ? 'done' : i === step ? 'current' : 'upcoming';
            return (
              <li
                key={s.key}
                className={`flex items-start gap-2.5 rounded-lg px-2.5 py-2 ${
                  state === 'current' ? 'bg-primary/5 border border-primary/20' : ''
                }`}
              >
                <span className="mt-0.5 shrink-0">
                  {state === 'done' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  ) : state === 'current' ? (
                    <Loader2 className={`h-4 w-4 text-primary ${busy ? 'animate-spin' : ''}`} />
                  ) : (
                    <Circle className="h-4 w-4 text-muted-foreground/40" />
                  )}
                </span>
                <span className="min-w-0">
                  <span
                    className={`block text-xs font-semibold ${
                      state === 'upcoming' ? 'text-muted-foreground' : 'text-foreground'
                    }`}
                  >
                    {s.label}
                  </span>
                  <span className="block text-[10px] uppercase tracking-wide text-muted-foreground/70">
                    {s.hint}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>

        {/* Panel */}
        <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
          {error && (
            <div className="mb-4 flex items-start gap-2 rounded-lg border border-danger-500/30 bg-danger-500/10 px-3 py-2 text-xs text-danger-600 dark:text-danger-400">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
            </div>
          )}

          {/* STEP 1 — Create */}
          {step === 0 && (
            <div className="space-y-4">
              <SectionTitle icon={Send2} title="Create the sender integration" />
              <p className="text-xs text-muted-foreground">
                This creates the integration and generates its signing credentials. For Ed25519 the
                private key is derived and never shown — only the public key is shared; for HMAC a
                shared secret is generated that both sides hold.
              </p>
              <div>
                <label className="mb-1 block text-xs font-semibold text-foreground">
                  Integration name
                </label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Acme HRMS — attendance webhook"
                  autoFocus
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-foreground">
                  Signing mode
                </label>
                <select
                  value={authType}
                  onChange={(e) => setAuthType(e.target.value as 'ED25519' | 'HMAC_SHA256')}
                  className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                >
                  <option value="ED25519">Ed25519 (public / private key — recommended)</option>
                  <option value="HMAC_SHA256">HMAC-SHA256 (shared secret)</option>
                </select>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {authType === 'ED25519'
                    ? 'The receiver verifies with your public key and can never forge events — preferred for external receivers.'
                    : 'A single secret both sides hold; the receiver recomputes the HMAC to verify. Simpler, but keep the secret safe.'}
                </p>
              </div>

              {/* Optional routing: Organization tag + Device filter */}
              <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3">
                <p className="text-[11px] font-semibold text-muted-foreground">
                  Routing (optional) — leave blank to send this company&rsquo;s punches from all
                  devices
                </p>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-foreground">
                    Organization
                  </label>
                  <select
                    value={organizationId}
                    onChange={(e) => setOrganizationId(e.target.value)}
                    className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                  >
                    <option value="">— Event organization —</option>
                    {organizationId && !orgs.some((o) => o.code === organizationId) && (
                      <option value={organizationId}>{organizationId} (unregistered)</option>
                    )}
                    {orgs.map((o) => (
                      <option key={o.code} value={o.code}>
                        {o.name} ({o.code})
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    Tagged into each delivered payload as{' '}
                    <span className="font-mono">organizationId</span>. Blank sends the punch&rsquo;s
                    own org.
                  </p>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-foreground">
                    Device filter
                  </label>
                  <DeviceMultiSelect
                    devices={devices}
                    value={deviceCode}
                    onChange={setDeviceCode}
                  />
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    Only deliver punches from the selected device(s). Leave empty for all devices.
                  </p>
                </div>
              </div>

              <div className="flex justify-end">
                <Button size="sm" onClick={createIntegration} disabled={busy}>
                  {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                  Create & continue
                </Button>
              </div>
            </div>
          )}

          {/* STEP 2 — Register on receiver */}
          {step === 1 && detail && (
            <div className="space-y-4">
              <SectionTitle icon={KeyRound} title="Register this sender on the receiver" />
              <p className="text-xs text-muted-foreground">
                On the receiver, open <strong>Register Sender</strong>, choose{' '}
                <strong>{algoLabel}</strong>, and paste the {isEd ? 'public key' : 'shared secret'}{' '}
                below. Keep the replay window at 300s and set it <strong>Active</strong>.
              </p>

              <KV label="Integration" value={detail.name} />
              <KV label="Integration ID" value={`#${detail.id}`} mono />
              <KV label="Algorithm" value={algoLabel} />
              {isEd && fingerprint && (
                <KV label="Public key fingerprint (SHA-256)" value={fingerprint} mono />
              )}

              {/* Ed25519: share the (non-secret) public key */}
              {isEd && pub && (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <KeyRound className="h-3.5 w-3.5 text-emerald-500" /> Ed25519 public key
                    </span>
                    <CopyBtn value={pub} label="Copy key" />
                  </div>
                  <code className="block max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-background/70 px-2 py-1.5 font-mono text-[10px]">
                    {pub}
                  </code>
                </div>
              )}

              {/* HMAC: share the secret — masked by default, reveal on demand */}
              {!isEd && hmacSecret && (
                <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/5 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <KeyRound className="h-3.5 w-3.5 text-indigo-500" /> HMAC shared secret
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setRevealSecret((v) => !v)}
                        className="rounded-md border border-border px-2 py-1 text-[11px] font-medium hover:bg-muted/50"
                      >
                        {revealSecret ? 'Hide' : 'Reveal'}
                      </button>
                      <CopyBtn value={hmacSecret} label="Copy secret" />
                    </div>
                  </div>
                  <code className="block break-all rounded bg-background/70 px-2 py-1.5 font-mono text-[10px]">
                    {revealSecret ? hmacSecret : `${hmacSecret.slice(0, 6)}${'•'.repeat(40)}`}
                  </code>
                  <p className="text-[10px] text-amber-600 dark:text-amber-400">
                    This is a secret — both sides hold it. Paste the exact same value into the
                    receiver and don&rsquo;t share it elsewhere.
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-foreground">
                  Receiver dashboard URL
                </label>
                <div className="flex items-center gap-2">
                  <Input
                    value={receiverBase}
                    onChange={(e) => onReceiverBaseChange(e.target.value)}
                    placeholder="http://acme-corp.localhost:8000"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!receiverUrl}
                    onClick={() => {
                      const p = new URLSearchParams({
                        register: '1',
                        name: detail.name,
                        algo: detail.authType,
                      });
                      // The Ed25519 public key is safe to pre-fill via URL; the HMAC
                      // secret is NOT — the operator pastes it from the copy button.
                      if (isEd && detail?.signing?.publicKeyBase64) {
                        p.set('key', detail.signing.publicKeyBase64);
                      }
                      window.open(
                        `${receiverUrl}/integrations?${p.toString()}`,
                        '_blank',
                        'noreferrer',
                      );
                    }}
                  >
                    <ExternalLink className="mr-1 h-3.5 w-3.5" /> Open &amp; prefill
                  </Button>
                </div>
                <p className="text-[10px] text-muted-foreground">
                  Opens the receiver&rsquo;s registration form with the name, algorithm
                  {isEd ? ' and public key pre-filled' : ' pre-filled — paste the secret above'}.
                </p>
              </div>

              <div className="flex items-center justify-between pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void load(detail.id)}
                  disabled={busy}
                >
                  Refresh
                </Button>
                <Button size="sm" onClick={() => advance('RECEIVER_REGISTERED')} disabled={busy}>
                  {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                  I&rsquo;ve registered it — continue
                </Button>
              </div>
            </div>
          )}

          {/* STEP 3 — Configure endpoint */}
          {step === 2 && detail && (
            <div className="space-y-4">
              <SectionTitle icon={Link2} title="Configure the delivery endpoint" />
              <p className="text-xs text-muted-foreground">
                On the receiver, copy this sender&rsquo;s <strong>Delivery URL (token)</strong> from
                the Webhook Integrations list and paste it here. This is where signed punches will
                be POSTed.
              </p>
              <div>
                <label className="mb-1 block text-xs font-semibold text-foreground">
                  Receiver delivery URL
                </label>
                <Input
                  value={endpointInput}
                  onChange={(e) => setEndpointInput(e.target.value)}
                  placeholder="http://acme-corp.localhost:8000/api/v1/webhooks/<token>/attendance"
                />
              </div>
              <div className="flex items-center justify-between">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => advance('AWAITING_RECEIVER_REGISTRATION')}
                  disabled={busy}
                >
                  Back
                </Button>
                <Button size="sm" onClick={saveEndpoint} disabled={busy}>
                  {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                  Save endpoint & continue
                </Button>
              </div>
            </div>
          )}

          {/* STEP 4 — Verify */}
          {step === 3 && detail && (
            <div className="space-y-4">
              <SectionTitle icon={Zap} title="Verify the connection" />
              <p className="text-xs text-muted-foreground">
                Sends a real, signed test punch to the receiver and checks it is accepted and
                processed. Nothing is faked — this is the actual delivery path.
              </p>
              <KV label="Endpoint" value={detail.endpointUrl || '(not set)'} mono />

              {verifyResult && (
                <div
                  className={`rounded-lg border px-3 py-2.5 text-xs ${
                    verifyResult.success
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : 'border-danger-500/30 bg-danger-500/10 text-danger-600 dark:text-danger-400'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    {verifyResult.success ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    )}
                    {verifyResult.success
                      ? `Verified — HTTP ${verifyResult.httpStatus} in ${verifyResult.latencyMs}ms`
                      : `Failed${verifyResult.httpStatus ? ` — HTTP ${verifyResult.httpStatus}` : ''} (${verifyResult.latencyMs}ms)`}
                  </div>
                  {verifyResult.response && (
                    <code className="mt-1 block break-all font-mono text-[10px] opacity-80">
                      {verifyResult.response}
                    </code>
                  )}
                  {!verifyResult.success && verifyResult.error && (
                    <code className="mt-1 block break-all font-mono text-[10px] opacity-80">
                      {verifyResult.error}
                    </code>
                  )}
                  {!verifyResult.success && (
                    <p className="mt-1.5 text-[11px]">
                      Check the public key matches on the receiver and the delivery URL points to
                      this sender&rsquo;s token, then retry.
                    </p>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setVerifyResult(null); // don't carry a stale failure back to this step
                    void advance('AWAITING_ENDPOINT_CONFIGURATION');
                  }}
                  disabled={busy}
                >
                  Back
                </Button>
                <Button size="sm" onClick={verify} disabled={busy}>
                  {busy ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Zap className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {verifyResult?.success ? 'Re-run test' : 'Run verification'}
                </Button>
              </div>
            </div>
          )}

          {/* STEP 5 — Done */}
          {step === 4 && detail && (
            <div className="space-y-4 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-500">
                <ShieldCheck className="h-6 w-6" />
              </div>
              <h2 className="text-base font-bold text-foreground">Integration is live</h2>
              <p className="mx-auto max-w-sm text-xs text-muted-foreground">
                <strong>{detail.name}</strong> is verified and active. Attendance punches matching
                its filters are now delivered to the receiver in real time.
              </p>
              <div className="mx-auto grid max-w-sm gap-1.5 text-left">
                <KV label="Status" value="ACTIVE" />
                <KV label="Signing" value={`${algoLabel} (verified)`} />
                <KV label="Endpoint" value={detail.endpointUrl} mono />
              </div>
              <div className="flex justify-center gap-2 pt-2">
                <Link href="/integrations">
                  <Button size="sm" variant="outline">
                    Back to integrations
                  </Button>
                </Link>
                <Link href="/live">
                  <Button size="sm">Simulate a punch</Button>
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- subcomponents */

function SectionTitle({
  icon: Icon,
  title,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
}) {
  return (
    <h2 className="flex items-center gap-2 text-sm font-bold text-foreground">
      <Icon className="h-4 w-4 text-primary" /> {title}
    </h2>
  );
}

function KV({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-border/30 py-1 last:border-0">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span
        className={`max-w-[60%] break-all text-right text-xs text-foreground ${mono ? 'font-mono' : 'font-medium'}`}
      >
        {value}
      </span>
    </div>
  );
}

/** Small local alias so we don't add another lucide import at the top. */
function Send2({ className }: { className?: string }) {
  return <Sparkles className={className} />;
}

/** Treat an empty/placeholder endpoint as "not yet configured". */
function isPlaceholderEndpoint(url?: string): boolean {
  return !url || url.trim() === '';
}
