'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Search, Cpu, FileText, X } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { APP_PAGES, type AppPage } from '@/lib/navigation';

interface DeviceHit {
  id: number;
  device_code: string;
  name: string;
  vendor: string;
}

type Item =
  | { kind: 'page'; page: AppPage }
  | { kind: 'device'; device: DeviceHit }
  | { kind: 'action'; label: string; href: string };

/**
 * Global command palette — opens with ⌘K / Ctrl+K (or by clicking the header
 * search box). Navigates to any page the user can access, jumps straight to a
 * device, and deep-searches the punch logs. Keyboard-driven: ↑/↓ + Enter.
 */
export function CommandPalette() {
  const router = useRouter();
  const { can } = useAuth();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [devices, setDevices] = useState<DeviceHit[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // ⌘K / Ctrl+K toggles the palette anywhere in the app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Load the device list once (for device search) when first opened.
  useEffect(() => {
    if (!open || !can('devices.view') || devices.length) return;
    (async () => {
      try {
        const res = await fetch('/api/devices', { cache: 'no-store' });
        if (res.ok) {
          const list = (await res.json()) as DeviceHit[];
          if (Array.isArray(list)) setDevices(list);
        }
      } catch {
        /* non-fatal */
      }
    })();
  }, [open, can, devices.length]);

  // Focus the input + lock body scroll while open; reset the query each open.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    const t = setTimeout(() => inputRef.current?.focus(), 20);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      clearTimeout(t);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  const q = query.trim().toLowerCase();

  const pages = useMemo(
    () =>
      APP_PAGES.filter((p) => !p.permission || can(p.permission)).filter(
        (p) =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          (p.keywords ?? '').includes(q) ||
          p.href.includes(q),
      ),
    [q, can],
  );

  const deviceHits = useMemo(() => {
    if (!q || !can('devices.view')) return [];
    return devices
      .filter(
        (d) =>
          d.device_code.toLowerCase().includes(q) ||
          (d.name ?? '').toLowerCase().includes(q) ||
          (d.vendor ?? '').toLowerCase().includes(q),
      )
      .slice(0, 6);
  }, [q, devices, can]);

  const items: Item[] = useMemo(() => {
    const list: Item[] = [
      ...pages.map((page): Item => ({ kind: 'page', page })),
      ...deviceHits.map((device): Item => ({ kind: 'device', device })),
    ];
    if (q && can('punches.view')) {
      list.push({
        kind: 'action',
        label: `Search Punch Logs for “${query.trim()}”`,
        href: `/punches?search=${encodeURIComponent(query.trim())}`,
      });
    }
    return list;
  }, [pages, deviceHits, q, query, can]);

  useEffect(() => {
    setActive(0);
  }, [q]);

  const go = useCallback(
    (item: Item) => {
      setOpen(false);
      if (item.kind === 'page') router.push(item.page.href);
      else if (item.kind === 'device') router.push(`/devices/${item.device.id}`);
      else router.push(item.href);
    },
    [router],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const it = items[active];
      if (it) go(it);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  // Keep the active row scrolled into view.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  return (
    <>
      {/* Trigger — mirrors the old header search box */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="hidden md:flex items-center gap-2.5 px-3 py-1.5 rounded-lg bg-muted/50 border border-border/80 text-xs text-muted-foreground w-72 hover:border-primary/40 hover:bg-background transition-all"
      >
        <Search className="w-3.5 h-3.5 shrink-0" />
        <span className="flex-1 text-left">Search devices, punches, pages…</span>
        <kbd className="hidden lg:inline-flex h-4 select-none items-center gap-1 rounded bg-background px-1.5 font-mono text-[10px] text-muted-foreground border border-border">
          ⌘K
        </kbd>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[60] flex items-start justify-start pt-[3.25rem] pl-6 pr-6"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
            onKeyDown={onKeyDown}
            className="w-full max-w-xl rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl ring-1 ring-black/5 dark:ring-white/10 overflow-hidden animate-in fade-in zoom-in-95 slide-in-from-top-2 duration-150"
          >
            <div className="flex items-center gap-2 px-3 border-b border-border">
              <Search className="h-4 w-4 text-muted-foreground shrink-0" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search pages, devices, punch logs…"
                className="flex-1 h-11 bg-transparent outline-none text-sm text-foreground placeholder:text-muted-foreground"
              />
              <kbd className="hidden sm:inline-flex select-none rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground border border-border">
                Esc
              </kbd>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close search"
                className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div ref={listRef} className="max-h-[52vh] overflow-y-auto py-2">
              {items.length === 0 ? (
                <div className="px-4 py-10 text-center text-xs text-muted-foreground">
                  No results{q ? ` for “${query.trim()}”` : ''}.
                </div>
              ) : (
                items.map((item, i) => {
                  const isActive = i === active;
                  const prevKind = i > 0 ? items[i - 1]!.kind : null;
                  const header =
                    item.kind !== prevKind ? (
                      <div className="px-3 pt-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        {item.kind === 'page'
                          ? 'Pages'
                          : item.kind === 'device'
                            ? 'Devices'
                            : 'Quick actions'}
                      </div>
                    ) : null;
                  const base = `w-full flex items-center gap-3 px-3 py-2 text-left text-sm rounded-md ${
                    isActive ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/60'
                  }`;
                  const key =
                    item.kind === 'page'
                      ? `p-${item.page.href}`
                      : item.kind === 'device'
                        ? `d-${item.device.id}`
                        : 'a-punches';

                  let row: React.ReactNode;
                  if (item.kind === 'page') {
                    const Icon = item.page.icon;
                    row = (
                      <button
                        data-idx={i}
                        type="button"
                        className={base}
                        onMouseEnter={() => setActive(i)}
                        onClick={() => go(item)}
                      >
                        <Icon className="h-4 w-4 text-muted-foreground shrink-0" />
                        <span className="flex-1 truncate text-foreground">{item.page.name}</span>
                        <span className="text-[10px] text-muted-foreground">{item.page.group}</span>
                      </button>
                    );
                  } else if (item.kind === 'device') {
                    row = (
                      <button
                        data-idx={i}
                        type="button"
                        className={base}
                        onMouseEnter={() => setActive(i)}
                        onClick={() => go(item)}
                      >
                        <Cpu className="h-4 w-4 text-muted-foreground shrink-0" />
                        <span className="flex-1 truncate">
                          <span className="font-mono text-foreground">
                            {item.device.device_code}
                          </span>
                          <span className="text-muted-foreground"> — {item.device.name}</span>
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          {item.device.vendor}
                        </span>
                      </button>
                    );
                  } else {
                    row = (
                      <button
                        data-idx={i}
                        type="button"
                        className={base}
                        onMouseEnter={() => setActive(i)}
                        onClick={() => go(item)}
                      >
                        <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
                        <span className="flex-1 truncate text-foreground">{item.label}</span>
                      </button>
                    );
                  }

                  return (
                    <div key={key} className="px-1.5">
                      {header}
                      {row}
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex items-center gap-3 px-3 py-2 border-t border-border text-[10px] text-muted-foreground">
              <span>
                <kbd className="font-mono">↑</kbd> <kbd className="font-mono">↓</kbd> navigate
              </span>
              <span>
                <kbd className="font-mono">↵</kbd> open
              </span>
              <span>
                <kbd className="font-mono">esc</kbd> close
              </span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
