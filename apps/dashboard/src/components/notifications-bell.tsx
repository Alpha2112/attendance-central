'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useState } from 'react';
import { Bell, KeyRound, MonitorSmartphone, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Button } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { deviceLabel } from '@/lib/user-agent';

interface Notice {
  key: string;
  /** NEW_DEVICE_SIGN_IN, PASSWORD_* or MFA_* (see the API's security-notices.ts). */
  kind: string;
  title: string;
  detail: string | null;
  ip: string | null;
  userAgent: string | null;
  at: string;
  /** New-device sign-ins only: still signed in? */
  active: boolean | null;
  byAdmin: boolean;
  unread: boolean;
}

/** Changes worth a "not you?" hint when the owner did not make them. */
const RISKY = new Set([
  'PASSWORD_CHANGED',
  'MFA_DISABLED',
  'MFA_AUTHENTICATOR_REPLACED',
  'MFA_RECOVERY_CODE_USED',
]);
const CALM = new Set(['MFA_ENABLED', 'MFA_RECOVERY_CODES_REGENERATED']);

function iconFor(n: Notice) {
  if (n.kind.startsWith('PASSWORD_')) return KeyRound;
  if (CALM.has(n.kind)) return ShieldCheck;
  return ShieldAlert;
}

function hrefFor(n: Notice): string {
  return n.kind.startsWith('MFA_') ? '/account/security' : '/account/sessions';
}

const REFRESH_MS = 60_000;

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(iso).toLocaleDateString();
}

/**
 * Header bell: the signed-in user's security notices — sign-ins from a device
 * the account had not used before (also emailed), and changes to their
 * password or two-step sign-in (by them or by an administrator). Unread state is kept on the
 * server, so it is the same in every browser; opening the bell marks them read.
 */
export function NotificationsBell() {
  const [notices, setNotices] = useState<Notice[]>([]);
  const [unread, setUnread] = useState(0);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/notices', { cache: 'no-store' });
      if (!res.ok) return; // signed out or offline: keep the bell quiet
      const body = (await res.json()) as { data?: Notice[]; unread?: number };
      setNotices(body.data ?? []);
      setUnread(body.unread ?? 0);
    } catch {
      /* best effort */
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [load]);

  const onOpenChange = (open: boolean) => {
    if (open && unread > 0) {
      setUnread(0); // the dots stay on the items until the next refresh
      void fetch('/api/auth/notices/seen', { method: 'POST' }).catch(() => undefined);
    }
    if (!open) void load();
  };

  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={unread ? `Notifications (${unread} unread)` : 'Notifications'}
          className="relative h-8 w-8 text-muted-foreground hover:text-foreground"
        >
          <Bell className="w-4 h-4" />
          {unread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-red-600 text-[10px] font-bold leading-4 text-white text-center">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 text-xs">
        <div className="px-2 py-1.5 font-semibold text-foreground">Notifications</div>
        <DropdownMenuSeparator />
        {notices.length === 0 ? (
          <p className="px-2 py-4 text-center text-muted-foreground">
            No security notices. New sign-ins and changes to your password or two-step sign-in will
            show here.
          </p>
        ) : (
          notices.slice(0, 8).map((n) => {
            const signIn = n.kind === 'NEW_DEVICE_SIGN_IN';
            const Icon = signIn ? ShieldAlert : iconFor(n);
            const warn = signIn ? n.active === true : !CALM.has(n.kind);
            const where = n.byAdmin
              ? 'By an administrator'
              : `${signIn ? '' : 'From '}${n.ip ?? 'Unknown address'}`;
            return (
              <DropdownMenuItem
                key={n.key}
                asChild
                className="cursor-pointer items-start gap-2 py-2"
              >
                <Link href={signIn ? '/account/sessions' : hrefFor(n)}>
                  <Icon
                    className={`mt-0.5 h-4 w-4 shrink-0 ${warn ? 'text-amber-600' : 'text-muted-foreground'}`}
                  />
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="flex items-center gap-1.5 font-semibold text-foreground">
                      {signIn ? `New sign-in from ${deviceLabel(n.userAgent)}` : n.title}
                      {n.unread && (
                        <span className="h-1.5 w-1.5 rounded-full bg-red-600" aria-label="unread" />
                      )}
                    </span>
                    <span className="block text-muted-foreground">
                      {where} · {ago(n.at)}
                      {signIn && ` · ${n.active ? 'Still signed in' : 'Signed out'}`}
                    </span>
                    {n.detail && <span className="block text-muted-foreground">{n.detail}</span>}
                    {signIn && n.active && (
                      <span className="block text-muted-foreground">
                        Not you? End it in Your sessions and change your password.
                      </span>
                    )}
                    {!signIn && !n.byAdmin && RISKY.has(n.kind) && (
                      <span className="block text-muted-foreground">
                        Not you? Change your password and contact your administrator.
                      </span>
                    )}
                  </span>
                </Link>
              </DropdownMenuItem>
            );
          })
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild className="cursor-pointer gap-2">
          <Link href="/account/sessions">
            <MonitorSmartphone className="h-3.5 w-3.5" />
            <span>Your sessions</span>
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
