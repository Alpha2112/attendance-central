import { describe, it, expect } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import {
  tenantScope,
  applyTenantScope,
  ownsTenantRow,
  assertTenantOwnership,
  resolveWriteTenantId,
} from '../modules/auth/tenant-scope.js';
import { type TenantContext } from '../modules/auth/auth.types.js';

/**
 * Unit tests for the row-level tenant isolation primitives (SaaS Phase 1).
 * These predicates are what every scoped service relies on, so they are the
 * single most important thing to prove: a tenant sees only its own rows, a
 * super-admin (platform) sees everything, and a tenant with no tenant resolved
 * is denied rather than granted a wildcard.
 */

const platform: TenantContext = {
  userId: 1,
  organizationId: 1,
  tenantId: 1,
  scope: 'PLATFORM',
};
const tenantA: TenantContext = {
  userId: 2,
  organizationId: 10,
  tenantId: 100,
  scope: 'TENANT',
};
const tenantNoTenant: TenantContext = {
  userId: 3,
  organizationId: 0,
  tenantId: null,
  scope: 'TENANT',
};

describe('tenantScope', () => {
  it('produces no predicate for platform scope (sees everything)', () => {
    expect(tenantScope(platform)).toEqual({ clause: '', params: [] });
  });

  it('scopes a tenant to its own tenant_id', () => {
    expect(tenantScope(tenantA)).toEqual({ clause: 'tenant_id = ?', params: [100] });
  });

  it('supports a qualified column for joined queries', () => {
    expect(tenantScope(tenantA, 'i.tenant_id')).toEqual({
      clause: 'i.tenant_id = ?',
      params: [100],
    });
  });

  it('fails safe (matches nothing) for a tenant with no resolved tenant', () => {
    expect(tenantScope(tenantNoTenant)).toEqual({ clause: '1 = 0', params: [] });
  });
});

describe('applyTenantScope', () => {
  it('appends the predicate and params for a tenant', () => {
    const where: string[] = ['a.status = ?'];
    const params: unknown[] = ['ACTIVE'];
    applyTenantScope(tenantA, where, params, 'a.tenant_id');
    expect(where).toEqual(['a.status = ?', 'a.tenant_id = ?']);
    expect(params).toEqual(['ACTIVE', 100]);
  });

  it('is a no-op for platform scope', () => {
    const where: string[] = ['a.status = ?'];
    const params: unknown[] = ['ACTIVE'];
    applyTenantScope(platform, where, params, 'a.tenant_id');
    expect(where).toEqual(['a.status = ?']);
    expect(params).toEqual(['ACTIVE']);
  });
});

describe('ownsTenantRow / assertTenantOwnership', () => {
  it('platform owns any row', () => {
    expect(ownsTenantRow(platform, 999)).toBe(true);
    expect(ownsTenantRow(platform, null)).toBe(true);
  });

  it('a tenant owns only rows carrying its tenant_id', () => {
    expect(ownsTenantRow(tenantA, 100)).toBe(true);
    expect(ownsTenantRow(tenantA, 200)).toBe(false); // another tenant's row
    expect(ownsTenantRow(tenantA, null)).toBe(false); // unassigned row
  });

  it('a tenant with no tenant owns nothing', () => {
    expect(ownsTenantRow(tenantNoTenant, 100)).toBe(false);
  });

  it('assertTenantOwnership throws 404 across tenants (does not reveal existence)', () => {
    expect(() => assertTenantOwnership(tenantA, 200, 'Device not found')).toThrow(
      NotFoundException,
    );
    expect(() => assertTenantOwnership(tenantA, 100)).not.toThrow();
    expect(() => assertTenantOwnership(platform, 200)).not.toThrow();
  });
});

describe('resolveWriteTenantId', () => {
  it('a tenant always writes into its own tenant (cannot target another)', () => {
    expect(resolveWriteTenantId(tenantA, 999)).toBe(100);
    expect(resolveWriteTenantId(tenantA, null)).toBe(100);
  });

  it('platform may target an explicit tenant, else falls back to its own', () => {
    expect(resolveWriteTenantId(platform, 555)).toBe(555);
    expect(resolveWriteTenantId(platform)).toBe(1);
  });
});
