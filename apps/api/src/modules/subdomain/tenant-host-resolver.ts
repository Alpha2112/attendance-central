import { Injectable, Inject } from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';
import { SubdomainService } from './subdomain.service.js';

export interface HostParts {
  /** The tenant label (leftmost), or null for apex / www / an unknown base. */
  subdomain: string | null;
  /** True when the host is the platform apex or www (the public landing). */
  isApex: boolean;
  /** True when the label is a reserved platform host (admin/api/auth/www…). */
  isReservedLabel: boolean;
}

export interface TenantHostMatch {
  id: number;
  name: string;
  status: string;
  subdomain: string | null;
  customDomain: string | null;
  matchedBy: 'subdomain' | 'custom_domain';
}

/**
 * Resolves an inbound HTTP host to a tenant (Tenant Workspaces Phase A).
 *
 * SECURITY: this maps a host to a tenant *identity* only. It never authorizes a
 * request — the caller must still verify that the authenticated user belongs to
 * the resolved tenant. The host selects which workspace is being addressed; the
 * user's own record decides whether they may enter it. This split is what closes
 * host-header spoofing: a forged host can at most point at a real tenant the
 * attacker still has no membership in.
 *
 * The root domain is configurable (APP_ROOT_DOMAIN); dev suffixes .lvh.me and
 * .localhost (both resolve to 127.0.0.1) work out of the box so subdomains are
 * testable locally without wildcard DNS.
 */
@Injectable()
export class TenantHostResolver {
  private static readonly DEV_SUFFIXES = ['.lvh.me', '.localhost'];
  private static readonly APEX_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(SubdomainService) private readonly subdomains: SubdomainService,
  ) {}

  private rootDomain(): string {
    return (process.env.APP_ROOT_DOMAIN || 'lvh.me').trim().toLowerCase();
  }

  /** Strips the port and splits a host into its tenant label (if any). */
  public parseHost(host: string | undefined | null): HostParts {
    const raw = (host || '').trim().toLowerCase();
    const noPort = raw.replace(/:\d+$/, '').replace(/\.$/, '');
    if (!noPort || TenantHostResolver.APEX_HOSTS.has(noPort)) {
      return { subdomain: null, isApex: true, isReservedLabel: false };
    }

    let label: string | null = null;

    // Dev suffixes first (e.g. acme.lvh.me, acme.localhost).
    const devSuffix = TenantHostResolver.DEV_SUFFIXES.find((s) => noPort.endsWith(s));
    if (devSuffix) {
      const head = noPort.slice(0, -devSuffix.length);
      label = head ? head.split('.')[0]! : null;
    } else {
      const root = this.rootDomain();
      if (noPort === root || noPort === `www.${root}`) {
        return {
          subdomain: null,
          isApex: noPort === root,
          isReservedLabel: noPort === `www.${root}`,
        };
      }
      if (noPort.endsWith(`.${root}`)) {
        label = noPort.slice(0, -`.${root}`.length).split('.')[0] || null;
      }
    }

    if (!label) return { subdomain: null, isApex: false, isReservedLabel: false };
    const reserved = this.subdomains.isReserved(label);
    return { subdomain: reserved ? null : label, isApex: false, isReservedLabel: reserved };
  }

  /**
   * Resolves a host to a tenant row, by subdomain or custom domain. Returns null
   * for apex/www, reserved labels, or an unknown tenant. Does NOT authorize.
   */
  public async resolve(host: string | undefined | null): Promise<TenantHostMatch | null> {
    const raw = (host || '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
    const parts = this.parseHost(host);

    if (parts.subdomain) {
      const rows = (await this.db.query(
        `SELECT id, name, status, subdomain, custom_domain FROM tenants WHERE subdomain = ? LIMIT 1`,
        [parts.subdomain],
      )) as Array<Record<string, unknown>>;
      if (rows[0]) return this.toMatch(rows[0], 'subdomain');
    }

    // A full custom domain never routes through the subdomain path; match it
    // directly — but only once it is ACTIVE (ownership verified + activated).
    if (raw && !parts.isApex) {
      const rows = (await this.db.query(
        `SELECT id, name, status, subdomain, custom_domain FROM tenants
          WHERE custom_domain = ? AND custom_domain_status = 'ACTIVE' LIMIT 1`,
        [raw],
      )) as Array<Record<string, unknown>>;
      if (rows[0]) return this.toMatch(rows[0], 'custom_domain');
    }

    return null;
  }

  private toMatch(
    row: Record<string, unknown>,
    matchedBy: 'subdomain' | 'custom_domain',
  ): TenantHostMatch {
    return {
      id: Number(row.id),
      name: String(row.name),
      status: String(row.status),
      subdomain: (row.subdomain as string) ?? null,
      customDomain: (row.custom_domain as string) ?? null,
      matchedBy,
    };
  }
}
