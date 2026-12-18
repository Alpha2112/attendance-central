/**
 * Host classification for tenant subdomain routing (Tenant Workspaces Phase B).
 *
 * Pure and dependency-free so it runs in the Edge middleware runtime AND in the
 * browser. It mirrors the backend TenantHostResolver.parseHost.
 *
 * Backward compatibility is the priority: plain `localhost` / `127.0.0.1` (and
 * any host we don't recognize) classify as `legacy` → the app behaves exactly as
 * it does today. New behavior applies only to recognized subdomain hosts.
 *
 * Dev subdomains work with no DNS via `*.lvh.me` and `*.localhost` (both resolve
 * to 127.0.0.1). Production uses NEXT_PUBLIC_ROOT_DOMAIN (e.g. yoursaas.com).
 */

export type HostKind = 'legacy' | 'landing' | 'admin' | 'auth' | 'tenant';

export interface HostInfo {
  kind: HostKind;
  /** The tenant label when kind === 'tenant', else null. */
  subdomain: string | null;
}

const LEGACY_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '']);
/** Dev base domains that provide subdomains without DNS setup. */
const DEV_ROOTS = ['lvh.me', 'localhost'];

function stripHost(host: string | undefined | null): string {
  return (host || '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

function labelToKind(label: string): HostInfo {
  switch (label) {
    case 'admin':
      return { kind: 'admin', subdomain: null };
    case 'auth':
      return { kind: 'auth', subdomain: null };
    case 'www':
    case 'api': // the API has its own host; nothing to render here
      return { kind: 'landing', subdomain: null };
    default:
      return { kind: 'tenant', subdomain: label };
  }
}

export function classifyHost(host: string | undefined | null, rootDomain?: string): HostInfo {
  const h = stripHost(host);
  if (LEGACY_HOSTS.has(h)) return { kind: 'legacy', subdomain: null };

  const configuredRoot = (rootDomain ?? process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? '')
    .trim()
    .toLowerCase();
  const bases = [...DEV_ROOTS, configuredRoot].filter(Boolean);

  for (const base of bases) {
    if (h === base || h === `www.${base}`) return { kind: 'landing', subdomain: null };
    if (h.endsWith(`.${base}`)) {
      const head = h.slice(0, -(base.length + 1));
      const label = head.split('.')[0];
      if (!label) return { kind: 'landing', subdomain: null };
      return labelToKind(label);
    }
  }

  // Unknown host → behave exactly as the legacy app (never break an unknown host).
  return { kind: 'legacy', subdomain: null };
}

export function isLegacyHost(host: string | undefined | null): boolean {
  return classifyHost(host).kind === 'legacy';
}

/**
 * The platform root domain for building cross-subdomain URLs (Phase C handoff).
 * Prefers NEXT_PUBLIC_ROOT_DOMAIN; otherwise derives it by stripping the leading
 * label of a recognized subdomain host (e.g. auth.lvh.me → lvh.me).
 */
export function rootDomainOf(host: string | undefined | null, rootDomain?: string): string {
  const configured = (rootDomain ?? process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? '').trim().toLowerCase();
  if (configured) return configured;
  const h = stripHost(host);
  const info = classifyHost(h);
  if (
    (info.kind === 'tenant' || info.kind === 'admin' || info.kind === 'auth') &&
    h.includes('.')
  ) {
    return h.split('.').slice(1).join('.');
  }
  // `www.<root>` is the landing page too; workspaces live under <root>, not under www.
  if (info.kind === 'landing' && h.startsWith('www.')) return h.slice(4);
  return h;
}
