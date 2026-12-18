'use client';

import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '@/lib/clipboard';
import { QrCode } from '@/components/qr-code';

/** "JBSWY3DPEHPK3PXP…" → "JBSW Y3DP EHPK 3PXP …" for typing into an app by hand. */
export const groupKey = (s: string) => s.replace(/(.{4})/g, '$1 ').trim();

/**
 * Step 1 of adding an authenticator: scan the QR code (or type the key), the
 * same on the sign-in screen and on My account → Two-step sign-in.
 */
export function AuthenticatorSetup({ secret, otpauthUri }: { secret: string; otpauthUri: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(secret)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <div className="space-y-3 text-xs text-muted-foreground">
      <p>
        Scan this QR code with an authenticator app (Google Authenticator, Microsoft Authenticator,
        1Password, Authy, …).
      </p>
      <div className="flex justify-center">
        <div className="rounded-lg border border-border bg-white p-2">
          <QrCode value={otpauthUri} label="Authenticator setup QR code" />
        </div>
      </div>
      <details className="rounded-lg bg-muted/40 p-2">
        <summary className="cursor-pointer select-none text-foreground">
          Can’t scan it? Enter this key instead
        </summary>
        <div className="mt-2 flex items-center gap-2">
          <code className="flex-1 break-all font-mono text-[12px] text-foreground">
            {groupKey(secret)}
          </code>
          <button
            type="button"
            onClick={copy}
            className="shrink-0 rounded-md border border-border px-2 py-1 text-[11px] hover:bg-muted flex items-center gap-1"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <p className="mt-2">
          Time-based, 6 digits, every 30 seconds. On this phone you can also{' '}
          <a href={otpauthUri} className="underline hover:text-foreground">
            open it in your authenticator app
          </a>
          .
        </p>
      </details>
      <p>Then enter the 6-digit code the app shows.</p>
    </div>
  );
}

/** One-time recovery codes, shown once, with copy + download. */
export function RecoveryCodesList({ codes }: { codes: string[] }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(codes.join('\n'))) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  const download = () => {
    const blob = new Blob(
      [
        `Techive Attendance — two-step sign-in recovery codes\nGenerated ${new Date().toUTCString()}\nEach code works once.\n\n${codes.join('\n')}\n`,
      ],
      { type: 'text/plain' },
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'techive-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="space-y-2">
      <ul className="grid grid-cols-2 gap-1 rounded-lg bg-muted/50 p-3 font-mono text-xs text-foreground">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-3 text-xs">
        <button
          type="button"
          onClick={copy}
          className="underline text-muted-foreground hover:text-foreground flex items-center gap-1"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy all'}
        </button>
        <button
          type="button"
          onClick={download}
          className="underline text-muted-foreground hover:text-foreground"
        >
          Download .txt
        </button>
      </div>
    </div>
  );
}
