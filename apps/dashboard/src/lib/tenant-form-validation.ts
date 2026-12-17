/**
 * Pure validation helpers for the shared tenant form (admin Provision Tenant +
 * public /register). Kept free of React/aliases so Vitest can import them.
 */

export interface TenantFormValues {
  organizationName: string;
  tenantCode: string;
  subdomain: string;
  businessType: string;
  industry: string;
  registrationNumber: string;
  orgEmail: string;
  phone: string;
  website: string;
  country: string;
  address: string;
  timezone: string;
  currency: string;
  adminFullName: string;
  adminEmail: string;
}

export function emptyTenantForm(timezone = 'UTC'): TenantFormValues {
  return {
    organizationName: '',
    tenantCode: '',
    subdomain: '',
    businessType: '',
    industry: '',
    registrationNumber: '',
    orgEmail: '',
    phone: '',
    website: '',
    country: '',
    address: '',
    timezone,
    currency: '',
    adminFullName: '',
    adminEmail: '',
  };
}

export type TenantFormErrors = Partial<
  Record<keyof TenantFormValues | 'password' | 'confirm', string>
>;

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** `tenants` column widths (migration 018) — mirrored by the API schemas. */
export const TENANT_LIMITS = {
  organizationName: 255,
  businessType: 100,
  industry: 100,
  registrationNumber: 100,
  orgEmail: 255,
  phone: 50,
  website: 255,
  country: 100,
  address: 500,
  currency: 10,
  adminFullName: 255,
} as const;

const tooLong = (v: string, max: number, label: string) =>
  v.trim().length > max ? `${label} must be ${max} characters or fewer.` : undefined;

/** Organisation section errors (name required; optional fields bounded/well-formed). */
export function validateOrganization(f: TenantFormValues): TenantFormErrors {
  const e: TenantFormErrors = {};
  if (!f.organizationName.trim()) e.organizationName = 'Organization name is required.';
  e.organizationName ??= tooLong(f.organizationName, 255, 'Organization name');
  e.businessType = tooLong(f.businessType, 100, 'Business type');
  e.industry = tooLong(f.industry, 100, 'Industry');
  e.registrationNumber = tooLong(f.registrationNumber, 100, 'Registration number');
  e.website = tooLong(f.website, 255, 'Website');
  return clean(e);
}

export function validateContact(f: TenantFormValues): TenantFormErrors {
  const e: TenantFormErrors = {};
  if (f.orgEmail.trim() && !EMAIL_RE.test(f.orgEmail.trim())) {
    e.orgEmail = 'Enter a valid email address.';
  }
  e.phone = tooLong(f.phone, 50, 'Phone');
  e.country = tooLong(f.country, 100, 'Country');
  e.address = tooLong(f.address, 500, 'Address');
  e.currency = tooLong(f.currency, 10, 'Currency');
  return clean(e);
}

export function validateAdministrator(f: TenantFormValues): TenantFormErrors {
  const e: TenantFormErrors = {};
  if (!f.adminFullName.trim()) e.adminFullName = 'Full name is required.';
  if (!EMAIL_RE.test(f.adminEmail.trim())) e.adminEmail = 'Enter a valid email address.';
  return clean(e);
}

function clean(e: TenantFormErrors): TenantFormErrors {
  return Object.fromEntries(Object.entries(e).filter(([, v]) => !!v)) as TenantFormErrors;
}

/** DNS-safe workspace label suggested from an organization name. */
export function slugifyWorkspace(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
}

export function passwordScore(pw: string): 0 | 1 | 2 | 3 | 4 {
  if (pw.length < 8) return 0;
  let s = 1;
  if (pw.length >= 12) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) s++;
  return Math.min(s, 4) as 1 | 2 | 3 | 4;
}
