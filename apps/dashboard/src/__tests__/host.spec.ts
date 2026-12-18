import { describe, expect, it } from 'vitest';
import { classifyHost, rootDomainOf } from '../lib/host';

describe('rootDomainOf (where workspace addresses are built)', () => {
  it('uses the apex itself on the landing page', () => {
    expect(rootDomainOf('lvh.me:3001', '')).toBe('lvh.me');
  });
  it('drops www. on the www landing page (regression: built tenant.www.<root>)', () => {
    expect(rootDomainOf('www.lvh.me:3001', '')).toBe('lvh.me');
    expect(rootDomainOf('www.localhost:3001', '')).toBe('localhost');
  });
  it('drops the workspace label on tenant / admin / auth hosts', () => {
    expect(rootDomainOf('tenant-test-tenant.lvh.me:3001', '')).toBe('lvh.me');
    expect(rootDomainOf('admin.lvh.me', '')).toBe('lvh.me');
    expect(rootDomainOf('auth.lvh.me', '')).toBe('lvh.me');
  });
  it('prefers a configured root domain', () => {
    expect(rootDomainOf('www.example.com', 'example.com')).toBe('example.com');
  });
});

describe('classifyHost', () => {
  it('treats apex and www as the landing page', () => {
    expect(classifyHost('lvh.me:3001', '').kind).toBe('landing');
    expect(classifyHost('www.localhost:3001', '').kind).toBe('landing');
  });
  it('treats other labels as tenant workspaces', () => {
    expect(classifyHost('demo-attendance-co.localhost:3001', '')).toEqual({
      kind: 'tenant',
      subdomain: 'demo-attendance-co',
    });
  });
});
