'use client';

import { useEffect, useState } from 'react';
import { classifyHost, type HostInfo } from './host';

export interface ResolvedHost extends HostInfo {
  /** False during SSR / first paint, true once the real host has been read. */
  ready: boolean;
}

/**
 * Client-side host classification (Tenant Workspaces Phase B). Starts as
 * `legacy` + not-ready during SSR / first paint so the app renders exactly as
 * today and hydration matches, then resolves the real host on mount. Consumers
 * gate host-dependent redirects on `ready` so no redirect fires before the host
 * is known. On plain localhost it stays `legacy`.
 */
export function useHost(): ResolvedHost {
  const [info, setInfo] = useState<ResolvedHost>({ kind: 'legacy', subdomain: null, ready: false });
  useEffect(() => {
    try {
      setInfo({ ...classifyHost(window.location.host), ready: true });
    } catch {
      setInfo({ kind: 'legacy', subdomain: null, ready: true });
    }
  }, []);
  return info;
}
