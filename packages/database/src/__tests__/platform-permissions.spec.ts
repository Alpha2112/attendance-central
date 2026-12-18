import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PLATFORM_ONLY_PERMISSION_CODES } from '../rbac/platform-permissions.js';

/**
 * TENANT_ADMIN is seeded as "every permission except the platform-only set", and
 * that set is also the ceiling of what a tenant may grant on /roles.
 */
describe('platform-only permissions', () => {
  it('the tenant registry (tenants.view) is platform-only', () => {
    expect(PLATFORM_ONLY_PERMISSION_CODES).toContain('tenants.view');
  });

  it('tenant billing stays tenant-grantable', () => {
    expect(PLATFORM_ONLY_PERMISSION_CODES).not.toContain('billing.view');
    expect(PLATFORM_ONLY_PERMISSION_CODES).not.toContain('billing.manage');
  });

  it('migration 037 revokes tenants.view only from TENANT_ADMIN and tenant custom roles', () => {
    const sql = readFileSync(
      fileURLToPath(
        new URL('../migrations/037_tenant_admin_drop_tenants_view.sql', import.meta.url),
      ),
      'utf8',
    );
    expect(sql).toMatch(/p\.code = 'tenants\.view'/);
    expect(sql).toMatch(/r\.code = 'TENANT_ADMIN' AND r\.is_system = 1/);
    expect(sql).toMatch(/r\.is_system = 0 AND r\.organization_id IS NOT NULL/);
    // Statements only (the header comment names the roles left untouched).
    const statements = sql
      .split('\n')
      .filter((l) => !l.trim().startsWith('--'))
      .join('\n');
    expect(statements).not.toMatch(/'SUPER_ADMIN'|'ADMIN'|'VIEWER'|DROP|TRUNCATE/);
  });
});
