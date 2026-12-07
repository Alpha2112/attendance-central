/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BadRequestException } from '@nestjs/common';

/**
 * Tenant Workspaces Phase A — subdomain identity + host resolution.
 * Covers slugify/validate/reserved, availability + unique generation, and the
 * host→tenant parser/resolver (the identity half of the spoofing-safe split).
 */

const h = vi.hoisted(() => ({ dbQuery: vi.fn() }));
vi.mock('@attendance/database', () => ({ DatabaseClient: class {} }));

const { SubdomainService } = await import('../modules/subdomain/subdomain.service.js');
const { TenantHostResolver } = await import('../modules/subdomain/tenant-host-resolver.js');
const { WorkspaceController } = await import('../modules/subdomain/workspace.controller.js');

const db = { query: h.dbQuery } as any;

beforeEach(() => vi.clearAllMocks());

describe('SubdomainService.slugify / validate', () => {
  const svc = () => new SubdomainService(db);

  it('slugifies names into safe labels', () => {
    expect(svc().slugify('Acme Corp!')).toBe('acme-corp');
    expect(svc().slugify('  Multiple   Spaces  ')).toBe('multiple-spaces');
    expect(svc().slugify('A.B_C/D')).toBe('a-b-c-d');
  });

  it('accepts a valid label and returns it normalized', () => {
    expect(svc().validate('Acme')).toBe('acme');
    expect(svc().validate('a1-b2')).toBe('a1-b2');
  });

  it('rejects bad format, length, consecutive hyphens and leading/trailing hyphens', () => {
    expect(() => svc().validate('a')).toThrow(BadRequestException); // too short
    expect(() => svc().validate('-abc')).toThrow(BadRequestException);
    expect(() => svc().validate('abc-')).toThrow(BadRequestException);
    expect(() => svc().validate('a--b')).toThrow(BadRequestException);
    expect(() => svc().validate('bad_underscore')).toThrow(BadRequestException);
    expect(() => svc().validate('a'.repeat(64))).toThrow(BadRequestException);
  });

  it('rejects reserved labels', () => {
    for (const r of ['admin', 'api', 'auth', 'www', 'billing', 'superadmin']) {
      expect(() => svc().validate(r)).toThrow(/reserved/i);
      expect(svc().isReserved(r)).toBe(true);
    }
  });
});

describe('SubdomainService.isAvailable / generateUnique', () => {
  it('isAvailable reflects the DB and supports excluding a tenant', async () => {
    h.dbQuery.mockResolvedValueOnce([]); // none
    expect(await new SubdomainService(db).isAvailable('acme')).toBe(true);
    h.dbQuery.mockResolvedValueOnce([{ id: 5 }]); // taken
    expect(await new SubdomainService(db).isAvailable('acme')).toBe(false);
  });

  it('generateUnique appends -2, -3… until a free label is found', async () => {
    // acme taken, acme-2 taken, acme-3 free
    h.dbQuery
      .mockResolvedValueOnce([{ id: 1 }])
      .mockResolvedValueOnce([{ id: 2 }])
      .mockResolvedValueOnce([]);
    const out = await new SubdomainService(db).generateUnique('Acme Corp');
    expect(out).toBe('acme-corp-3');
  });

  it('generateUnique skips a reserved base without a DB hit', async () => {
    // base "api" is reserved → first candidate tried is "api-2"
    h.dbQuery.mockResolvedValueOnce([]); // api-2 free
    const out = await new SubdomainService(db).generateUnique('api');
    expect(out).toBe('api-2');
  });
});

describe('TenantHostResolver.parseHost', () => {
  const r = () => new TenantHostResolver(db, new SubdomainService(db));

  it('extracts the tenant label from dev hosts', () => {
    expect(r().parseHost('acme.lvh.me:3001')).toMatchObject({ subdomain: 'acme', isApex: false });
    expect(r().parseHost('acme.localhost')).toMatchObject({ subdomain: 'acme' });
  });

  it('treats apex / localhost as no tenant', () => {
    expect(r().parseHost('localhost:3001')).toMatchObject({ subdomain: null, isApex: true });
    expect(r().parseHost('127.0.0.1')).toMatchObject({ subdomain: null, isApex: true });
  });

  it('flags reserved labels as not-a-tenant', () => {
    expect(r().parseHost('admin.lvh.me')).toMatchObject({ subdomain: null, isReservedLabel: true });
    expect(r().parseHost('api.lvh.me')).toMatchObject({ subdomain: null, isReservedLabel: true });
  });

  it('honors a configured root domain', () => {
    const prev = process.env.APP_ROOT_DOMAIN;
    process.env.APP_ROOT_DOMAIN = 'yoursaas.com';
    try {
      expect(r().parseHost('acme.yoursaas.com')).toMatchObject({ subdomain: 'acme' });
      expect(r().parseHost('www.yoursaas.com')).toMatchObject({ subdomain: null });
      expect(r().parseHost('yoursaas.com')).toMatchObject({ subdomain: null, isApex: true });
    } finally {
      process.env.APP_ROOT_DOMAIN = prev;
    }
  });
});

describe('WorkspaceController (public resolution)', () => {
  const make = () => new WorkspaceController(new SubdomainService(db));

  it('returns exists:false for a blank or unknown subdomain', async () => {
    expect(await make().workspace('')).toEqual({ exists: false, subdomain: null });
    h.dbQuery.mockResolvedValueOnce([]); // unknown
    expect(await make().workspace('nope')).toMatchObject({ exists: false, subdomain: 'nope' });
  });

  it('returns identity (name + status) for a known workspace, nothing sensitive', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 11, name: 'Acme', status: 'ACTIVE' }]);
    const out = await make().workspace('ACME');
    expect(out).toEqual({ exists: true, subdomain: 'acme', name: 'Acme', status: 'ACTIVE' });
  });

  it('subdomain-check: available for a valid, free label', async () => {
    h.dbQuery.mockResolvedValueOnce([]); // free
    expect(await make().subdomainCheck('acme')).toEqual({ available: true, normalized: 'acme' });
  });

  it('subdomain-check: rejects a reserved/invalid label without claiming availability', async () => {
    const out = await make().subdomainCheck('admin');
    expect(out.available).toBe(false);
    expect(out.normalized).toBeNull();
    expect(out.reason).toMatch(/reserved/i);
  });

  it('subdomain-check: reports a taken label', async () => {
    h.dbQuery.mockResolvedValueOnce([{ id: 3 }]); // taken
    const out = await make().subdomainCheck('acme');
    expect(out).toMatchObject({ available: false, normalized: 'acme' });
  });
});

describe('TenantHostResolver.resolve', () => {
  it('resolves a subdomain host to a tenant (identity only, never authorization)', async () => {
    h.dbQuery.mockResolvedValueOnce([
      { id: 11, name: 'Acme', status: 'ACTIVE', subdomain: 'acme', custom_domain: null },
    ]);
    const out = await new TenantHostResolver(db, new SubdomainService(db)).resolve('acme.lvh.me:3001');
    expect(out).toMatchObject({ id: 11, name: 'Acme', matchedBy: 'subdomain' });
  });

  it('returns null for a reserved host without querying by subdomain', async () => {
    // admin.* is reserved → no subdomain lookup; custom_domain lookup finds nothing
    h.dbQuery.mockResolvedValue([]);
    const out = await new TenantHostResolver(db, new SubdomainService(db)).resolve('admin.lvh.me');
    expect(out).toBeNull();
  });
});
