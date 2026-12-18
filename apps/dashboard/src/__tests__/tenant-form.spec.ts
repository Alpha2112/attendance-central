import { describe, expect, it } from 'vitest';
import {
  emptyTenantForm,
  passwordScore,
  slugifyWorkspace,
  validateAdministrator,
  validateContact,
  validateOrganization,
} from '../lib/tenant-form-validation';

const base = () => emptyTenantForm('UTC');

describe('shared tenant form validators (admin Provision + public /register)', () => {
  it('requires an organization name and caps field lengths at the column widths', () => {
    expect(validateOrganization(base()).organizationName).toMatch(/required/);
    const f = { ...base(), organizationName: 'Acme', industry: 'x'.repeat(101) };
    const e = validateOrganization(f);
    expect(e.organizationName).toBeUndefined();
    expect(e.industry).toMatch(/100/);
    expect(validateOrganization({ ...base(), organizationName: 'Acme' })).toEqual({});
  });

  it('accepts a blank organization email but rejects a malformed one', () => {
    expect(validateContact(base())).toEqual({});
    expect(validateContact({ ...base(), orgEmail: 'not-an-email' }).orgEmail).toBeTruthy();
    expect(validateContact({ ...base(), phone: '1'.repeat(51) }).phone).toBeTruthy();
  });

  it('requires administrator name and a valid email', () => {
    const e = validateAdministrator(base());
    expect(e.adminFullName).toBeTruthy();
    expect(e.adminEmail).toBeTruthy();
    expect(
      validateAdministrator({
        ...base(),
        adminFullName: 'Dana Demo',
        adminEmail: 'dana@example.com',
      }),
    ).toEqual({});
  });

  it('slugifies workspace addresses to DNS-safe labels', () => {
    expect(slugifyWorkspace('  Demo Attendance Co.  ')).toBe('demo-attendance-co');
    expect(slugifyWorkspace('Ünïcode & Co')).toBe('n-code-co');
    expect(slugifyWorkspace('a'.repeat(80))).toHaveLength(63);
  });

  it('scores password strength', () => {
    expect(passwordScore('short')).toBe(0);
    expect(passwordScore('abcdefgh')).toBe(1);
    expect(passwordScore('Abcdefgh1234!')).toBe(4);
  });
});
