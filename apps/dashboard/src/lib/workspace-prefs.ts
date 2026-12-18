'use client';

/**
 * Per-viewer Workspace Switcher preferences (recents + favorites).
 *
 * Stored in localStorage, scoped to THIS origin only, and purely a convenience:
 * they never affect authorization or which workspaces the server returns. Every
 * access is wrapped in try/catch so a private window / blocked storage degrades
 * to "no preferences" rather than throwing.
 */

const RECENTS_KEY = 'ws:recents';
const FAVORITES_KEY = 'ws:favorites';
const MAX_RECENTS = 5;

function read(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function write(key: string, values: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(values));
  } catch {
    /* ignore — storage unavailable */
  }
}

/** Recently switched-to workspace keys (subdomains), most-recent first. */
export function getRecents(): string[] {
  return read(RECENTS_KEY);
}

export function addRecent(subdomain: string): void {
  if (!subdomain) return;
  const next = [subdomain, ...read(RECENTS_KEY).filter((s) => s !== subdomain)].slice(
    0,
    MAX_RECENTS,
  );
  write(RECENTS_KEY, next);
}

/** Pinned/favorite workspace keys (subdomains). */
export function getFavorites(): string[] {
  return read(FAVORITES_KEY);
}

export function isFavorite(subdomain: string): boolean {
  return read(FAVORITES_KEY).includes(subdomain);
}

export function toggleFavorite(subdomain: string): string[] {
  if (!subdomain) return read(FAVORITES_KEY);
  const current = read(FAVORITES_KEY);
  const next = current.includes(subdomain)
    ? current.filter((s) => s !== subdomain)
    : [...current, subdomain];
  write(FAVORITES_KEY, next);
  return next;
}
