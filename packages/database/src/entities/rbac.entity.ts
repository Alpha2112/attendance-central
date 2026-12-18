import { type RowDataPacket } from 'mysql2/promise';

export interface UserEntity extends RowDataPacket {
  id: number;
  organization_id: number;
  email: string;
  password_hash: string;
  full_name: string;
  avatar_url: string | null;
  status: string; // ACTIVE | INACTIVE
  /** NULL until the user confirms their email (Phase 2 onboarding). */
  email_verified_at: Date | null;
  must_change_password: number; // 0 | 1
  last_login_at: Date | null;
  // Two-step verification (migration 040). Never returned by any API view.
  mfa_secret_enc?: string | null;
  mfa_enabled_at?: Date | null;
  mfa_last_step?: number | null;
  mfa_recovery_hashes?: string | null;
  mfa_pending_secret_enc?: string | null;
  mfa_failed_attempts?: number;
  mfa_locked_until?: Date | null;
  /** A platform administrator turned off their own two-step (migration 048). */
  mfa_opted_out_at?: Date | null;
  /** Sessions issued before this are refused (sign out everywhere). */
  sessions_valid_after?: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface RoleEntity extends RowDataPacket {
  id: number;
  organization_id: number | null;
  code: string;
  name: string;
  description: string | null;
  is_system: number; // 0 | 1
  created_at: Date;
  updated_at: Date;
}

export interface PermissionEntity extends RowDataPacket {
  id: number;
  code: string;
  name: string;
  description: string;
  module: string;
  page: string;
  action: string;
  created_at: Date;
}

export interface CreateUserDto {
  email: string;
  passwordHash: string;
  fullName: string;
  avatarUrl?: string | null;
  status?: string;
  mustChangePassword?: boolean;
  organizationId?: number;
}

export interface CreateRoleDto {
  code: string;
  name: string;
  description?: string | null;
  isSystem?: boolean;
  organizationId?: number | null;
}
