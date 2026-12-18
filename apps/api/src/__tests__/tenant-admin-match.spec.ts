import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tenantAdminRoleMatch } from '../modules/roles/tenant-admin-role.js';

/**
 * TENANT_ADMIN must always be matched as THE platform-managed system role
 * (code + is_system + organization_id NULL) — never by code alone, which a
 * same-coded tenant role could satisfy. Use `tenantAdminRoleMatch(alias)`.
 */
const modulesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'modules');

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return p.endsWith('.ts') && !p.endsWith('tenant-admin-role.ts') ? [p] : [];
  });

describe('TENANT_ADMIN lookups', () => {
  it('no API module matches TENANT_ADMIN by code alone in SQL', () => {
    const offenders = sourceFiles(modulesDir).filter((f) =>
      /code\s*=\s*'TENANT_ADMIN'/.test(readFileSync(f, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  it('the shared predicate pins the global system role', () => {
    expect(tenantAdminRoleMatch('r')).toBe(
      "r.code = 'TENANT_ADMIN' AND r.is_system = 1 AND r.organization_id IS NULL",
    );
  });
});
