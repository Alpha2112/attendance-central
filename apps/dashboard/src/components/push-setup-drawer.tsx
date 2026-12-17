'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Info,
  Link2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { copyText } from '@/lib/clipboard';

export interface PushSetupDevice {
  id: string;
  code: string;
  name: string;
  vendor: string;
  serialNumber?: string;
  hasPushToken?: boolean;
  /** Terminal address as registered — used to link to its own web page. */
  host?: string;
  port?: number;
  useHttps?: boolean;
}

interface PushSetupDrawerProps {
  device: PushSetupDevice;
  /** Full URL — only known right after create/rotate (the token is never stored). */
  pushUrl: string | null;
  pushPath: string;
  pushBases: string[];
  busy: boolean;
  writesBlocked: boolean;
  writesBlockedTitle?: string;
  onSelectBase: (base: string) => void;
  onCreate: () => void;
  onRevoke: () => void;
  onClose: () => void;
  onCopied: (label: string) => void;
}

/** One copyable value with its own "copied" feedback. */
function CopyRow({
  label,
  value,
  mono = true,
  onCopied,
}: {
  label: string;
  value: string;
  mono?: boolean;
  onCopied: (label: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div className="flex items-start gap-3 px-3 py-2.5">
      <dt className="w-24 shrink-0 pt-1 text-[11px] text-muted-foreground">{label}</dt>
      <dd
        className={`min-w-0 flex-1 break-all pt-0.5 text-xs text-foreground ${mono ? 'font-mono' : ''}`}
      >
        {value}
      </dd>
      <button
        type="button"
        onClick={() => {
          void copyText(value);
          setCopied(true);
          onCopied(label);
        }}
        aria-label={`Copy ${label}`}
        title={`Copy ${label}`}
        className="shrink-0 rounded-md border border-border/70 p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5 text-emerald-500" />
        ) : (
          <Copy className="h-3.5 w-3.5" />
        )}
      </button>
    </div>
  );
}

/** Inline value with a small copy button, for use inside running text. */
function InlineCopy({
  value,
  label,
  onCopied,
}: {
  value: string;
  label: string;
  onCopied: (label: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <span className="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md border border-border/70 bg-muted/40 py-0.5 pl-2 pr-0.5 align-middle">
      <span className="break-all font-mono text-[11px] text-foreground">{value}</span>
      <button
        type="button"
        onClick={() => {
          void copyText(value);
          setCopied(true);
          onCopied(label);
        }}
        aria-label={`Copy ${label}`}
        title={`Copy ${label}`}
        className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
      </button>
    </span>
  );
}

/** The terminal's own web page, from its registered address (null if unknown). */
function terminalWebUrl(device: PushSetupDevice): string | null {
  const host = String(device.host ?? '').trim();
  if (!host) return null;
  const scheme = device.useHttps ? 'https' : 'http';
  const port = Number(device.port);
  const defaultPort = device.useHttps ? 443 : 80;
  return `${scheme}://${host}${port && port !== defaultPort ? `:${port}` : ''}`;
}

/** A value shown without a copy button (fixed setting). */
function PlainRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-3 px-3 py-2.5">
      <dt className="w-24 shrink-0 text-[11px] text-muted-foreground">{label}</dt>
      <dd className="flex-1 text-xs text-foreground">{value}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h4>
      {children}
    </section>
  );
}

function Steps({ steps }: { steps: React.ReactNode[] }) {
  return (
    <ol className="space-y-2.5">
      {steps.map((s, i) => (
        <li key={i} className="flex gap-3 text-xs leading-relaxed text-foreground">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-semibold text-primary">
            {i + 1}
          </span>
          <span className="pt-0.5">{s}</span>
        </li>
      ))}
    </ol>
  );
}

function splitUrl(url: string | null): { host: string; port: string; path: string } | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return {
      host: u.hostname,
      port: u.port || (u.protocol === 'https:' ? '443' : '80'),
      path: u.pathname,
    };
  } catch {
    return null; // placeholder address such as http://<api-server>:4000
  }
}

/**
 * Side drawer to set up push for one terminal: the values to enter on the
 * terminal (each copyable) and step-by-step instructions for its vendor.
 * Hikvision gets a per-terminal secret URL (shown once); ZKTeco uses the fixed
 * ADMS / Cloud Server paths and identifies itself by serial number.
 */
export function PushSetupDrawer({
  device,
  pushUrl,
  pushPath,
  pushBases,
  busy,
  writesBlocked,
  writesBlockedTitle,
  onSelectBase,
  onCreate,
  onRevoke,
  onClose,
  onCopied,
}: PushSetupDrawerProps) {
  const isZk = device.vendor === 'ZKTECO';
  const isOn = device.hasPushToken === true;
  const parts = splitUrl(pushUrl);
  const placeholder = Boolean(pushUrl && !parts);
  // Rotate / turn off take effect immediately — confirm them in place.
  const [confirming, setConfirming] = useState<null | 'rotate' | 'revoke'>(null);

  useEffect(() => setConfirming(null), [device.id, pushUrl]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const webUrl = terminalWebUrl(device);
  const currentBase = pushUrl ? pushUrl.slice(0, pushUrl.length - pushPath.length) : '';

  const primaryLabel = isZk
    ? isOn
      ? 'Show server settings'
      : 'Turn on push'
    : isOn
      ? 'Rotate URL'
      : 'Create push URL';

  const runPrimary = () => {
    if (!isZk && isOn && confirming !== 'rotate') {
      setConfirming('rotate');
      return;
    }
    setConfirming(null);
    onCreate();
  };
  const runRevoke = () => {
    if (confirming !== 'revoke') {
      setConfirming('revoke');
      return;
    }
    setConfirming(null);
    onRevoke();
  };

  // Portal to <body>: an animated (transformed) page container would otherwise
  // become the containing block and the drawer would not cover the header.
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150"
        onClick={() => !busy && onClose()}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Push setup for ${device.code}`}
        className="relative flex h-full w-full max-w-lg flex-col border-l border-border bg-card shadow-2xl animate-in slide-in-from-right-[100%] duration-300 ease-out"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border/60 bg-muted/20 p-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg border border-primary/30 bg-primary/10 p-2 text-primary">
              <Link2 className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                {isZk ? 'Push setup · Cloud Server (ADMS)' : 'Push setup · HTTP Listening'}
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {device.name} · <span className="font-mono">{device.code}</span> ·{' '}
                {isZk ? 'ZKTeco' : 'Hikvision'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                isOn
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'border-border bg-muted/40 text-muted-foreground'
              }`}
            >
              {isOn ? 'Push on' : 'Not set up'}
            </span>
            <button
              onClick={() => !busy && onClose()}
              aria-label="Close"
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-6 overflow-y-auto p-4">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {isZk
              ? 'The terminal connects to this server and sends each punch within seconds. Punches it couldn’t send are kept on the terminal and re-sent automatically when it reconnects.'
              : 'The terminal sends each punch to this server the moment it happens. A backup pull still runs, so nothing is missed if push stops for a while.'}
          </p>

          {/* Connection details */}
          <Section title="Values to enter on the terminal">
            {pushUrl ? (
              <div className="space-y-3">
                {pushBases.length > 1 && (
                  <label className="block text-[11px] text-muted-foreground">
                    Server address the terminal can reach
                    <select
                      className="mt-1 h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
                      value={currentBase}
                      onChange={(e) => onSelectBase(e.target.value)}
                    >
                      {pushBases.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {placeholder && (
                  <p className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-[11px] text-amber-700 dark:text-amber-300">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    The server address couldn’t be detected. Use the IP address of the computer
                    running the API (the terminal must be able to reach it).
                  </p>
                )}
                <dl className="divide-y divide-border/60 rounded-lg border border-border/60">
                  {isZk ? (
                    <>
                      <PlainRow label="Server mode" value="ADMS" />
                      <PlainRow label="Domain name" value="Off" />
                      {parts && (
                        <>
                          <CopyRow label="Server address" value={parts.host} onCopied={onCopied} />
                          <CopyRow label="Server port" value={parts.port} onCopied={onCopied} />
                        </>
                      )}
                      <PlainRow label="HTTPS / proxy" value="Off" />
                      {device.serialNumber && (
                        <CopyRow
                          label="Serial number"
                          value={device.serialNumber}
                          onCopied={onCopied}
                        />
                      )}
                    </>
                  ) : (
                    <>
                      <PlainRow label="Protocol" value="HTTP" />
                      {parts && (
                        <>
                          <CopyRow label="IP / host" value={parts.host} onCopied={onCopied} />
                          <CopyRow label="Port" value={parts.port} onCopied={onCopied} />
                          <CopyRow label="URL" value={parts.path} onCopied={onCopied} />
                        </>
                      )}
                      <CopyRow label="Full URL" value={pushUrl} onCopied={onCopied} />
                    </>
                  )}
                </dl>
                {!isZk && (
                  <p className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
                    <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    Shown only now — it can’t be displayed again. The URL identifies this terminal,
                    so keep it private. Rotating creates a new URL and the old one stops working
                    immediately.
                  </p>
                )}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
                {isZk
                  ? isOn
                    ? 'Push is on. Select “Show server settings” to see the values to enter on the terminal.'
                    : 'Push is off — punches this terminal sends are refused. Turn it on to get the values to enter on the terminal.'
                  : isOn
                    ? 'This terminal already has a push URL. For security it can’t be shown again. Rotate it to get a new URL (the old one stops working).'
                    : 'This terminal has no push URL yet. Create one to get the values to enter on the terminal.'}
              </div>
            )}
          </Section>

          {/* How to connect */}
          <Section title="How to connect the terminal">
            {isZk ? (
              <Steps
                steps={[
                  <>
                    At the terminal
                    {device.host ? (
                      <>
                        {' '}
                        <InlineCopy value={device.host} label="Terminal IP" onCopied={onCopied} />
                      </>
                    ) : null}
                    , press <b>M/OK</b> and sign in to the menu as an administrator. (ZKTeco
                    terminals are set up from their own menu, not a web page.)
                  </>,
                  device.serialNumber ? (
                    <>
                      Open <b>System Info → Device Info</b> and check the serial number is{' '}
                      <InlineCopy
                        value={device.serialNumber}
                        label="Serial number"
                        onCopied={onCopied}
                      />{' '}
                      exactly. The server recognises the terminal by it.
                    </>
                  ) : (
                    <>
                      Open <b>System Info → Device Info</b>, note the serial number, and add it to
                      this device (Edit). The server recognises the terminal by it — push is refused
                      without it.
                    </>
                  ),
                  <>
                    Open <b>COMM. → Cloud Server Setting</b> (on some models <b>ADMS</b>). Set{' '}
                    <b>Server mode</b> to ADMS and turn <b>Enable domain name</b> off.
                  </>,
                  parts ? (
                    <>
                      Enter <b>Server address</b>{' '}
                      <InlineCopy value={parts.host} label="Server address" onCopied={onCopied} />{' '}
                      and <b>Server port</b>{' '}
                      <InlineCopy value={parts.port} label="Server port" onCopied={onCopied} />.
                      Leave HTTPS and proxy off.
                    </>
                  ) : (
                    <>
                      Enter the <b>Server address</b> and <b>Server port</b> —{' '}
                      {isOn ? 'select “Show server settings”' : 'turn push on'} below to see them.
                      Leave HTTPS and proxy off.
                    </>
                  ),
                  <>Save. The terminal shows a cloud icon on its home screen once connected.</>,
                  <>
                    Make a test punch. The device page’s <b>Punch collection</b> card shows push as{' '}
                    <b>Active</b> and the punch appears within a few seconds.
                  </>,
                ]}
              />
            ) : (
              <Steps
                steps={[
                  webUrl ? (
                    <>
                      On a computer on the same network, open the terminal’s web page{' '}
                      <InlineCopy value={webUrl} label="Terminal address" onCopied={onCopied} /> in
                      a browser and sign in as <b>admin</b> (the terminal’s admin password).
                    </>
                  ) : (
                    <>
                      Open the terminal’s web page in a browser (its IP address, e.g.{' '}
                      <span className="font-mono">http://192.168.1.64</span>) and sign in as{' '}
                      <b>admin</b>. Add the IP to this device to show its exact address here.
                    </>
                  ),
                  <>
                    Go to <b>Configuration → Network → Advanced Settings → HTTP Listening</b> (on
                    some models <b>Event → Alarm Host</b> or <b>HTTP Listening</b>).
                  </>,
                  <>
                    Enter the <b>IP / host</b>, <b>Port</b> and <b>URL</b> shown above, with
                    protocol <b>HTTP</b>. (Some models take the full URL in one field.)
                  </>,
                  <>Save, and use the page’s Test button if it has one.</>,
                  <>
                    Make a test punch. The device page’s <b>Punch collection</b> card shows push as{' '}
                    <b>Active</b> and the punch appears within a second.
                  </>,
                ]}
              />
            )}
          </Section>

          {/* Troubleshooting */}
          <Section title="If it doesn’t connect">
            <ul className="space-y-1.5 text-xs leading-relaxed text-muted-foreground">
              <li className="flex gap-2">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                The terminal and the server must be on the same network (or the server must be
                reachable from the terminal’s network).
              </li>
              <li className="flex gap-2">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                On the server computer, allow incoming connections on port {parts?.port ??
                  '4000'}{' '}
                in the firewall.
              </li>
              <li className="flex gap-2">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                If the server’s IP address changes, update it on the terminal. A fixed IP (DHCP
                reservation) for the server avoids this.
              </li>
              {isZk && (
                <li className="flex gap-2">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  Set this device’s <b>Terminal timezone</b> to the zone the terminal clock uses —
                  ZKTeco punches carry only the local time.
                </li>
              )}
            </ul>
          </Section>
        </div>

        {/* Footer */}
        <div className="shrink-0 space-y-2 border-t border-border/60 bg-muted/20 p-3">
          {confirming && (
            <p className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-[11px] text-amber-700 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {confirming === 'rotate'
                ? 'The current URL stops working immediately — the terminal must be updated with the new one. Select Rotate URL again to confirm.'
                : isZk
                  ? 'Punches this terminal sends will be refused until push is turned on again. Select Turn off push again to confirm.'
                  : 'The terminal can no longer push until a new URL is created (the backup pull keeps running). Select Revoke again to confirm.'}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              {isOn && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs text-danger-600 dark:text-danger-400"
                  disabled={busy}
                  onClick={runRevoke}
                >
                  {isZk ? 'Turn off push' : 'Revoke'}
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              {confirming && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs"
                  disabled={busy}
                  onClick={() => setConfirming(null)}
                >
                  Cancel
                </Button>
              )}
              <Button
                variant={isOn ? 'outline' : 'default'}
                size="sm"
                className="h-8 gap-1.5 text-xs"
                disabled={busy || writesBlocked}
                title={writesBlocked ? writesBlockedTitle : undefined}
                onClick={runPrimary}
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : isOn && !isZk ? (
                  <RefreshCw className="h-3.5 w-3.5" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                {primaryLabel}
              </Button>
              <Button size="sm" className="h-8 text-xs" disabled={busy} onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
