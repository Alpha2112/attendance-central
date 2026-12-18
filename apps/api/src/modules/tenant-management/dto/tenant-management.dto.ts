import { type TenantProfileFields } from '../../registration/registration.service.js';

export interface TenantListFilters {
  search?: string;
  status?: string; // PENDING | ACTIVE | SUSPENDED | ARCHIVED
  verification?: string; // UNVERIFIED | PENDING | VERIFIED | REJECTED
  sort?: string; // created_at | name | status
  dir?: 'asc' | 'desc';
  from?: string; // YYYY-MM-DD (created_at)
  to?: string;
  limit?: number;
  offset?: number;
}

export interface ProvisionTenantDto extends TenantProfileFields {
  organizationName?: string;
  tenantCode?: string;
  /** Desired workspace subdomain; auto-generated from the name when omitted. */
  subdomain?: string;
  timezone?: string;
  adminFullName?: string;
  adminEmail?: string;
  /** EMAIL (invite + email verification) or DIRECT (super-admin verifies now). */
  verifyMethod?: 'EMAIL' | 'DIRECT';
  verificationNote?: string;
}

export interface VerifyTenantDto {
  decision?: 'VERIFY' | 'REJECT';
  note?: string;
}

export type LifecycleAction = 'activate' | 'suspend' | 'reactivate' | 'archive';

export interface LifecycleDto {
  note?: string;
}

export interface BulkTenantDto {
  ids?: number[];
  action?: 'activate' | 'suspend' | 'archive' | 'verify';
  note?: string;
}
