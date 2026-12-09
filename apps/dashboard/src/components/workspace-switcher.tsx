'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Boxes,
  Check,
  ChevronsUpDown,
  Loader2,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Star,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { useHost } from '@/lib/use-host';
import { useWorkspaces, useWorkspaceSwitch, type WorkspaceItem } from '@/lib/use-workspaces';
import { addRecent, getFavorites, getRecents, toggleFavorite } from '@/lib/workspace-prefs';

function initials(name: string): string {
  const parts = (name || '?').trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
}

function planLabel(plan: string | null): string | null {
  if (!plan) return null;
  return plan.charAt(0).toUpperCase() + plan.slice(1).toLowerCase();
}

function statusTone(status: string | null): { label: string; cls: string } | null {
  if (!status) return null;
  const s = status.toUpperCase();
  if (s === 'ACTIVE') return { label: 'Active', cls: 'text-emerald-600 dark:text-emerald-400' };
  if (s === 'SUSPENDED') return { label: 'Suspended', cls: 'text-amber-600 dark:text-amber-400' };
  return { label: s.charAt(0) + s.slice(1).toLowerCase(), cls: 'text-muted-foreground' };
}

/** A single selectable workspace row. */
function WorkspaceRow({
  item,
  active,
  switching,
  favorite,
  onSelect,
  onToggleFavorite,
}: {
  item: WorkspaceItem;
  active: boolean;
  switching: boolean;
  favorite: boolean;
  onSelect: () => void;
  onToggleFavorite: () => void;
}) {
  const plan = planLabel(item.plan);
  const tone = statusTone(item.status);
  return (
    <div className="relative group">
      <button
        type="button"
        data-ws-item
        role="menuitemradio"
        aria-checked={active}
        onClick={onSelect}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 pr-9 text-left transition-colors outline-none',
          'focus-visible:ring-2 focus-visible:ring-ring',
          active ? 'bg-secondary' : 'hover:bg-muted/60',
        )}
      >
        <span
          className={cn(
            'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[10px] font-bold',
            active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
          )}
          aria-hidden
        >
          {initials(item.name)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-semibold text-foreground">{item.name}</span>
          {(plan || tone) && (
            <span className="block truncate text-[10px] text-muted-foreground">
              {plan}
              {plan && tone ? ' · ' : ''}
              {tone && <span className={tone.cls}>{tone.label}</span>}
            </span>
          )}
        </span>
        {switching ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
        ) : active ? (
          <Check className="h-4 w-4 shrink-0 text-foreground" aria-hidden />
        ) : null}
      </button>
      {/* Favorite toggle (sibling, not nested, to keep valid semantics). */}
      <button
        type="button"
        onClick={onToggleFavorite}
        aria-label={favorite ? `Unpin ${item.name}` : `Pin ${item.name}`}
        aria-pressed={favorite}
        className={cn(
          'absolute right-1.5 top-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center rounded-md transition-colors',
          'hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring outline-none',
          favorite
            ? 'text-amber-500'
            : 'text-transparent group-hover:text-muted-foreground focus-visible:text-muted-foreground',
        )}
      >
        <Star className={cn('h-3.5 w-3.5', favorite && 'fill-current')} />
      </button>
    </div>
  );
}

function SectionLabel({ children, count }: { children: React.ReactNode; count?: number }) {
  return (
    <div className="flex items-center justify-between px-2 pb-1 pt-2">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/80">
        {children}
      </span>
      {count != null && (
        <span className="text-[10px] font-mono text-muted-foreground/70">{count}</span>
      )}
    </div>
  );
}

/**
 * Global Workspace Switcher — the sidebar brand block becomes the trigger for a
 * search-first workspace panel (popover on desktop, bottom sheet on mobile).
 * Switching reuses the authorized cross-subdomain handoff; identity is preserved.
 */
export function WorkspaceSwitcher({ collapsed = false }: { collapsed?: boolean }) {
  const router = useRouter();
  const { user, can } = useAuth();
  const host = useHost();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [isMobile, setIsMobile] = useState(false);
  const [favTick, setFavTick] = useState(0);

  const { result, loading, loadingMore, error: listError, loadMore } = useWorkspaces(open, search);
  const { switchTo, switchingKey, error: switchError, clearError } = useWorkspaceSwitch();

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setSearch('');
    clearError();
    triggerRef.current?.focus();
  }, [clearError]);

  // Responsive surface: popover (desktop) vs bottom sheet (mobile).
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  // Dismiss on outside-click / Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  // Focus the search field when the panel opens.
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => searchRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [open]);

  const isTenantHost = host.kind === 'tenant' && !!host.subdomain;
  const isAdminContext =
    host.kind === 'admin' || (host.kind === 'legacy' && user?.scope === 'PLATFORM');
  const activeKey = isTenantHost
    ? `tenant:${host.subdomain}`
    : isAdminContext
      ? 'admin'
      : user?.tenantSubdomain
        ? `tenant:${user.tenantSubdomain}`
        : null;

  const isPlatform = !!result?.platformAdmin?.available;
  const showFooter = isPlatform && !isTenantHost && can('tenants.manage');

  // Trigger identity.
  const adminContextLabel = isAdminContext && !isTenantHost;
  const triggerTitle = adminContextLabel
    ? 'Platform Administration'
    : result?.current?.name || user?.tenantSubdomain || 'Workspace';
  const triggerSub = adminContextLabel
    ? 'Administration'
    : result?.current
      ? [planLabel(result.current.plan), statusTone(result.current.status)?.label]
          .filter(Boolean)
          .join(' · ') || 'Organization Workspace'
      : 'Organization Workspace';

  // Favorites / recents intersected with what the server returned.
  const favorites = useMemo(() => (open ? getFavorites() : []), [open, favTick]);
  const recents = useMemo(() => (open ? getRecents() : []), [open]);
  const items = result?.items ?? [];
  const favItems = items.filter((i) => i.subdomain && favorites.includes(i.subdomain));
  const favSet = new Set(favItems.map((i) => i.subdomain));
  const recentItems = items.filter(
    (i) => i.subdomain && recents.includes(i.subdomain) && !favSet.has(i.subdomain),
  );
  const recentSet = new Set(recentItems.map((i) => i.subdomain));
  const otherItems = items.filter((i) => !favSet.has(i.subdomain) && !recentSet.has(i.subdomain));

  const switchTenant = (it: WorkspaceItem) => {
    const key = `tenant:${it.subdomain}`;
    if (!it.subdomain || key === activeKey) {
      close();
      return;
    }
    addRecent(it.subdomain);
    void switchTo({ kind: 'tenant', subdomain: it.subdomain }, key);
  };
  const switchAdmin = () => {
    if (activeKey === 'admin') {
      close();
      return;
    }
    void switchTo({ kind: 'admin' }, 'admin');
  };
  const onToggleFav = (sub: string | null) => {
    if (!sub) return;
    toggleFavorite(sub);
    setFavTick((n) => n + 1);
  };

  // Arrow-key movement across the selectable rows.
  const onPanelKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const nodes = Array.from(
      panelRef.current?.querySelectorAll<HTMLElement>('[data-ws-item]') ?? [],
    );
    if (nodes.length === 0) return;
    e.preventDefault();
    const idx = nodes.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') nodes[Math.min(idx + 1, nodes.length - 1)]?.focus();
    else if (idx <= 0) searchRef.current?.focus();
    else nodes[idx - 1]?.focus();
  };

  const searching = search.trim().length > 0;

  // Switching between workspaces is gated by `workspaces.switch` (super-admin
  // only). Everyone else sees a static identity badge — same look, no dropdown —
  // so the sidebar header still shows where they are without offering a switch.
  const canSwitch = can('workspaces.switch');
  if (!canSwitch) {
    return (
      <div
        className={cn(
          'flex items-center rounded-xl border border-border/80 bg-muted/40',
          collapsed ? 'h-10 w-10 justify-center' : 'w-full gap-2.5 px-2.5 py-2',
        )}
        title={collapsed ? triggerTitle : undefined}
        aria-label={`Current workspace: ${triggerTitle}`}
      >
        <span
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm"
          aria-hidden
        >
          {adminContextLabel ? <ShieldCheck className="h-4 w-4" /> : <Boxes className="h-4 w-4" />}
        </span>
        {!collapsed && (
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate text-xs font-semibold tracking-tight text-foreground">
              {triggerTitle}
            </span>
            <span className="block truncate text-[10px] text-muted-foreground">{triggerSub}</span>
          </span>
        )}
      </div>
    );
  }

  const panel = (
    <div
      ref={panelRef}
      role="menu"
      aria-label="Workspaces"
      onKeyDown={onPanelKeyDown}
      className={cn(
        'flex flex-col overflow-hidden border border-border bg-popover text-popover-foreground shadow-2xl',
        isMobile
          ? 'fixed inset-x-0 bottom-0 z-50 max-h-[85vh] rounded-t-2xl animate-in slide-in-from-bottom-4'
          : 'absolute left-0 top-full z-50 mt-2 w-80 rounded-xl animate-in fade-in-0 zoom-in-95',
      )}
    >
      {isMobile && (
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-border" aria-hidden />
      )}

      {/* Search */}
      <div className="shrink-0 border-b border-border/70 p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={searchRef}
            type="text"
            role="searchbox"
            aria-label="Search workspaces"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search workspaces…"
            className="h-9 w-full rounded-lg border border-border bg-background pl-8 pr-8 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                searchRef.current?.focus();
              }}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {switchError && (
          <div
            role="alert"
            className="mx-1 mb-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-700 dark:text-amber-400"
          >
            {switchError}
          </div>
        )}

        {/* Platform Administration */}
        {isPlatform && !searching && (
          <>
            <SectionLabel>Platform</SectionLabel>
            <button
              type="button"
              data-ws-item
              role="menuitemradio"
              aria-checked={activeKey === 'admin'}
              onClick={switchAdmin}
              className={cn(
                'flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                activeKey === 'admin' ? 'bg-secondary' : 'hover:bg-muted/60',
              )}
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-foreground text-background">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold text-foreground">
                  Platform Administration
                </span>
                <span className="block truncate text-[10px] text-muted-foreground">
                  Global administration workspace
                </span>
              </span>
              {switchingKey === 'admin' ? (
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              ) : activeKey === 'admin' ? (
                <Check className="h-4 w-4 text-foreground" />
              ) : null}
            </button>
          </>
        )}

        {/* Loading skeleton */}
        {loading && items.length === 0 && (
          <div className="space-y-1 p-1" aria-hidden>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-2.5 px-2 py-1.5">
                <div className="h-7 w-7 shrink-0 animate-pulse rounded-lg bg-muted" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-2.5 w-24 animate-pulse rounded bg-muted" />
                  <div className="h-2 w-16 animate-pulse rounded bg-muted/70" />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* List error */}
        {listError && !loading && (
          <div role="alert" className="p-4 text-center text-xs text-muted-foreground">
            {listError}
          </div>
        )}

        {/* Favorites */}
        {favItems.length > 0 && (
          <>
            <SectionLabel>Favorites</SectionLabel>
            {favItems.map((it) => (
              <WorkspaceRow
                key={`fav-${it.tenantId}`}
                item={it}
                active={`tenant:${it.subdomain}` === activeKey}
                switching={switchingKey === `tenant:${it.subdomain}`}
                favorite
                onSelect={() => switchTenant(it)}
                onToggleFavorite={() => onToggleFav(it.subdomain)}
              />
            ))}
          </>
        )}

        {/* Recently accessed */}
        {recentItems.length > 0 && (
          <>
            <SectionLabel>Recent</SectionLabel>
            {recentItems.map((it) => (
              <WorkspaceRow
                key={`rec-${it.tenantId}`}
                item={it}
                active={`tenant:${it.subdomain}` === activeKey}
                switching={switchingKey === `tenant:${it.subdomain}`}
                favorite={false}
                onSelect={() => switchTenant(it)}
                onToggleFavorite={() => onToggleFav(it.subdomain)}
              />
            ))}
          </>
        )}

        {/* All workspaces */}
        {otherItems.length > 0 && (
          <>
            <SectionLabel count={result?.total}>
              {isPlatform ? 'Tenant Workspaces' : 'Your Workspace'}
            </SectionLabel>
            {otherItems.map((it) => (
              <WorkspaceRow
                key={it.tenantId}
                item={it}
                active={`tenant:${it.subdomain}` === activeKey}
                switching={switchingKey === `tenant:${it.subdomain}`}
                favorite={!!it.subdomain && favorites.includes(it.subdomain)}
                onSelect={() => switchTenant(it)}
                onToggleFavorite={() => onToggleFav(it.subdomain)}
              />
            ))}
            {result?.nextOffset != null && (
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium text-muted-foreground hover:bg-muted/60 disabled:opacity-60"
              >
                {loadingMore && <Loader2 className="h-3 w-3 animate-spin" />}
                Load more
              </button>
            )}
          </>
        )}

        {/* Empty / no-results */}
        {!loading && !listError && items.length === 0 && (
          <div className="flex flex-col items-center gap-1.5 px-4 py-8 text-center">
            <Boxes className="h-7 w-7 text-muted-foreground/60" />
            <p className="text-xs font-medium text-foreground">
              {searching ? 'No workspaces match your search' : 'No workspaces available'}
            </p>
            {searching && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="text-[11px] font-medium text-primary hover:underline"
              >
                Clear search
              </button>
            )}
          </div>
        )}
      </div>

      {/* Footer actions */}
      {showFooter && (
        <div className="flex shrink-0 items-center gap-1 border-t border-border/70 p-1.5">
          {can('tenants.provision') && (
            <button
              type="button"
              onClick={() => {
                close();
                router.push('/tenants');
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[11px] font-semibold text-foreground hover:bg-muted/60"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Workspace
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              close();
              router.push('/tenants');
            }}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[11px] font-semibold text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          >
            <Settings className="h-3.5 w-3.5" />
            Manage Workspaces
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div ref={rootRef} className={cn('relative', collapsed ? '' : 'flex-1 min-w-0')}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Switch workspace"
        onClick={() => (open ? close() : setOpen(true))}
        className={cn(
          'flex items-center rounded-xl border border-border/80 bg-muted/40 transition-colors hover:bg-muted/70 outline-none focus-visible:ring-2 focus-visible:ring-ring',
          collapsed ? 'h-10 w-10 justify-center' : 'w-full gap-2.5 px-2.5 py-2',
          open && 'bg-muted/70',
        )}
        title={collapsed ? triggerTitle : undefined}
      >
        <span
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm"
          aria-hidden
        >
          {adminContextLabel ? <ShieldCheck className="h-4 w-4" /> : <Boxes className="h-4 w-4" />}
        </span>
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1 text-left">
              <span className="block truncate text-xs font-semibold tracking-tight text-foreground">
                {triggerTitle}
              </span>
              <span className="block truncate text-[10px] text-muted-foreground">{triggerSub}</span>
            </span>
            <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          </>
        )}
      </button>

      {open && (
        <>
          {isMobile && (
            <div
              className="fixed inset-0 z-40 bg-black/40 animate-in fade-in-0"
              aria-hidden
              onClick={close}
            />
          )}
          {panel}
        </>
      )}
    </div>
  );
}
