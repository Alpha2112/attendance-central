import { Injectable, Inject, BadRequestException } from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';

/**
 * Subdomain identity for tenant workspaces (Tenant Workspaces Phase A).
 *
 * A subdomain is purely an identity/routing label on the shared, row-level
 * isolated database — it never selects a different DB or shard. This service
 * owns the single source of truth for: what a valid label looks like, which
 * labels are reserved for the platform, whether one is free, and how to mint a
 * unique one from a tenant's name. It is reused by provisioning, the super-admin
 * domain console, and (later) host resolution.
 */
@Injectable()
export class SubdomainService {
  /** Labels the platform keeps for itself; a tenant can never claim these. */
  static readonly RESERVED: ReadonlySet<string> = new Set([
    'admin',
    'api',
    'auth',
    'www',
    'app',
    'mail',
    'smtp',
    'imap',
    'ftp',
    'root',
    'support',
    'help',
    'status',
    'static',
    'assets',
    'cdn',
    'blog',
    'dashboard',
    'portal',
    'superadmin',
    'super-admin',
    'public',
    'internal',
    'system',
    'billing',
    'payment',
    'payments',
    'checkout',
    'login',
    'logout',
    'register',
    'signup',
    'test',
    'staging',
    'dev',
  ]);

  static readonly MIN_LENGTH = 2;
  static readonly MAX_LENGTH = 63;
  /** RFC-1035 label: starts/ends alphanumeric, hyphens allowed in between. */
  private static readonly FORMAT = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

  constructor(@Inject(DatabaseClient) private readonly db: DatabaseClient) {}

  /** Lower-cases, replaces runs of non-alphanumerics with a single hyphen, trims. */
  public slugify(input: string): string {
    return (input || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, SubdomainService.MAX_LENGTH)
      .replace(/-+$/g, '');
  }

  public normalize(input: string): string {
    return (input || '').trim().toLowerCase();
  }

  public isReserved(subdomain: string): boolean {
    return SubdomainService.RESERVED.has(this.normalize(subdomain));
  }

  /**
   * Validates format, length and reserved status. Throws BadRequestException
   * with a human-readable reason, or returns the normalized value when valid.
   */
  public validate(subdomain: string): string {
    const s = this.normalize(subdomain);
    if (!s) throw new BadRequestException('A subdomain is required.');
    if (s.length < SubdomainService.MIN_LENGTH)
      throw new BadRequestException(
        `Subdomain must be at least ${SubdomainService.MIN_LENGTH} characters.`,
      );
    if (s.length > SubdomainService.MAX_LENGTH)
      throw new BadRequestException(
        `Subdomain must be at most ${SubdomainService.MAX_LENGTH} characters.`,
      );
    if (!SubdomainService.FORMAT.test(s))
      throw new BadRequestException(
        'Subdomain may contain only lowercase letters, numbers and hyphens, and cannot start or end with a hyphen.',
      );
    if (s.includes('--'))
      throw new BadRequestException('Subdomain cannot contain consecutive hyphens.');
    if (this.isReserved(s)) throw new BadRequestException(`"${s}" is a reserved subdomain.`);
    return s;
  }

  /** Public workspace lookup by subdomain (identity only — never authorizes). */
  public async lookup(
    subdomain: string,
  ): Promise<{ id: number; name: string; status: string } | null> {
    const s = this.normalize(subdomain);
    if (!s) return null;
    const rows = (await this.db.query(
      `SELECT id, name, status FROM tenants WHERE subdomain = ? LIMIT 1`,
      [s],
    )) as Array<{ id: number; name: string; status: string }>;
    return rows[0] ? { id: Number(rows[0].id), name: rows[0].name, status: rows[0].status } : null;
  }

  /** True when no other tenant (optionally excluding one) owns this subdomain. */
  public async isAvailable(subdomain: string, exceptTenantId?: number): Promise<boolean> {
    const s = this.normalize(subdomain);
    const rows = (await this.db.query(
      `SELECT id FROM tenants WHERE subdomain = ?${exceptTenantId ? ' AND id <> ?' : ''} LIMIT 1`,
      exceptTenantId ? [s, exceptTenantId] : [s],
    )) as Array<{ id: number }>;
    return rows.length === 0;
  }

  /**
   * Mints a unique, valid, non-reserved subdomain from a base name, appending
   * -2, -3… on collision. Used when a human didn't choose one (provisioning).
   */
  public async generateUnique(baseName: string): Promise<string> {
    let base = this.slugify(baseName);
    if (base.length < SubdomainService.MIN_LENGTH) base = `t-${base}`.replace(/-+$/g, '');
    if (base.length < SubdomainService.MIN_LENGTH) base = 'tenant';
    base = base.slice(0, 55).replace(/-+$/g, ''); // leave room for a numeric suffix

    const taken = (candidate: string): boolean => this.isReserved(candidate);
    let candidate = base;
    for (let i = 2; i < 1000; i++) {
      if (!taken(candidate) && (await this.isAvailable(candidate))) return candidate;
      candidate = `${base}-${i}`;
    }
    // Extremely unlikely fallback.
    return `${base}-${Date.now().toString(36)}`.slice(0, SubdomainService.MAX_LENGTH);
  }
}
