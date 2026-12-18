'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { rootDomainOf } from './host';

export interface WorkspaceItem {
  tenantId: number;
  subdomain: string | null;
  name: string;
  plan: string | null;
  status: string | null;
}

export interface WorkspaceListResult {
  current: WorkspaceItem | null;
  platformAdmin?: { available: true };
  items: WorkspaceItem[];
  total: number;
  nextOffset: number | null;
}

/**
 * Loads the caller's switchable workspaces from GET /api/workspaces. Fetches the
 * first page when the panel opens and (debounced) whenever the search changes;
 * `loadMore` appends the next server page. Stale requests are aborted so a fast
 * typer never sees out-of-order results. Authorization is entirely server-side —
 * this only renders what the API returns for the current principal.
 */
export function useWorkspaces(open: boolean, search: string) {
  const [result, setResult] = useState<WorkspaceListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const fetchPage = useCallback(async (term: string, offset: number, append: boolean) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      const params = new URLSearchParams();
      if (term) params.set('search', term);
      params.set('offset', String(offset));
      const res = await fetch(`/api/workspaces?${params.toString()}`, {
        cache: 'no-store',
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error('Could not load workspaces.');
      const data = (await res.json()) as WorkspaceListResult;
      setResult((prev) =>
        append && prev ? { ...data, items: [...prev.items, ...data.items] } : data,
      );
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      setError(e instanceof Error ? e.message : 'Could not load workspaces.');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const term = search.trim();
    const delay = term ? 250 : 0; // debounce typing; load immediately on open
    const t = setTimeout(() => void fetchPage(term, 0, false), delay);
    return () => clearTimeout(t);
  }, [open, search, fetchPage]);

  // Drop in-flight work and reset when the panel closes.
  useEffect(() => {
    if (!open) abortRef.current?.abort();
  }, [open]);

  const loadMore = useCallback(() => {
    if (result?.nextOffset != null && !loadingMore) {
      void fetchPage(search.trim(), result.nextOffset, true);
    }
  }, [result, search, loadingMore, fetchPage]);

  return { result, loading, loadingMore, error, loadMore };
}

export type SwitchTarget = { kind: 'admin' } | { kind: 'tenant'; subdomain: string };

/**
 * Switches workspace by minting an authorized handoff ticket and navigating to
 * the destination host's /auth/callback. The server authorizes the target; a
 * rejection surfaces as an error WITHOUT navigating, so the app stays consistent.
 */
export function useWorkspaceSwitch() {
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const switchTo = useCallback(async (target: SwitchTarget, key: string) => {
    setError(null);
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setSwitchingKey(key);
    try {
      const res = await fetch('/api/auth/handoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target }),
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error?.message || data?.message || 'Could not open that workspace.');
      }
      const { ticket, destination } = data as {
        ticket: string;
        destination: { kind: 'admin' | 'tenant' | 'legacy'; subdomain: string | null };
      };
      const label = destination.kind === 'admin' ? 'admin' : destination.subdomain;
      if (!ticket || !label) throw new Error('That workspace is not reachable.');
      const root = rootDomainOf(window.location.host);
      const port = window.location.port ? `:${window.location.port}` : '';
      const destHost = `${label}.${root}`;
      // Full-page navigation to the destination origin (new host = fresh session).
      window.location.href = `${window.location.protocol}//${destHost}${port}/auth/callback?ticket=${encodeURIComponent(
        ticket,
      )}`;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      setError(e instanceof Error ? e.message : 'Could not open that workspace.');
      setSwitchingKey(null);
    }
  }, []);

  return { switchTo, switchingKey, error, clearError: () => setError(null) };
}
