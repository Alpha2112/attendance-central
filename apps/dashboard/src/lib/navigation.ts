import {
  LayoutDashboard,
  Fingerprint,
  FileText,
  DownloadCloud,
  Cpu,
  Link2,
  FileSpreadsheet,
  Building2,
  Send,
  RotateCcw,
  ShieldAlert,
  Activity,
  Settings as SettingsIcon,
  Users,
  ShieldCheck,
  KeyRound,
  MonitorSmartphone,
} from 'lucide-react';
import type React from 'react';

/** A navigable page in the app — used by the command palette (⌘K). */
export interface AppPage {
  name: string;
  href: string;
  /** Permission required to see/visit it (undefined = always visible). */
  permission?: string;
  /** Extra search terms so the palette matches on synonyms, not just the name. */
  keywords?: string;
  icon: React.ComponentType<{ className?: string }>;
  group: string;
}

export const APP_PAGES: AppPage[] = [
  {
    name: 'Dashboard',
    href: '/',
    permission: 'dashboard.view',
    icon: LayoutDashboard,
    group: 'Core Platform',
    keywords: 'home overview metrics control plane',
  },
  {
    name: 'Live Punch Stream',
    href: '/live',
    permission: 'punches.view',
    icon: Fingerprint,
    group: 'Core Platform',
    keywords: 'realtime kafka feed live stream',
  },
  {
    name: 'Punch Logs',
    href: '/punches',
    permission: 'punches.view',
    icon: FileText,
    group: 'Core Platform',
    keywords: 'attendance records history logs',
  },
  {
    name: 'Manual Sync',
    href: '/sync',
    permission: 'punches.manual_sync',
    icon: DownloadCloud,
    group: 'Core Platform',
    keywords: 'terminal pull historical fetch sync',
  },
  {
    name: 'Device Registry',
    href: '/devices',
    permission: 'devices.view',
    icon: Cpu,
    group: 'Device Fleet',
    keywords: 'terminals hardware hikvision zkteco suprema anviz',
  },
  {
    name: 'Identity Mappings',
    href: '/mappings',
    permission: 'mappings.view',
    icon: Link2,
    group: 'Device Fleet',
    keywords: 'employee vendor user id map mapping',
  },
  {
    name: 'Bulk Import',
    href: '/mappings/import',
    permission: 'mappings.bulk_import',
    icon: FileSpreadsheet,
    group: 'Device Fleet',
    keywords: 'csv mappings upload wizard import',
  },
  {
    name: 'Organizations & Tenants',
    href: '/organizations',
    permission: 'organizations.view',
    icon: Building2,
    group: 'Outbound & Telemetry',
    keywords: 'org tenant hierarchy company',
  },
  {
    name: 'Integrations & Outbox',
    href: '/integrations',
    permission: 'integrations.view',
    icon: Send,
    group: 'Outbound & Telemetry',
    keywords: 'webhook outbox dispatch kafka subscription',
  },
  {
    name: 'Punch Log Recovery',
    href: '/recovery',
    permission: 'deliveries.view',
    icon: RotateCcw,
    group: 'Outbound & Telemetry',
    keywords: 'webhook delivery failed resend redeliver recovery undelivered retry',
  },
  {
    name: 'Alerts & DLQ',
    href: '/alerts',
    permission: 'alerts.view',
    icon: ShieldAlert,
    group: 'Outbound & Telemetry',
    keywords: 'dead letter queue failures retry',
  },
  {
    name: 'Audit Logs',
    href: '/audit',
    permission: 'audit.view',
    icon: Activity,
    group: 'Outbound & Telemetry',
    keywords: 'trail history actions',
  },
  {
    name: 'Platform Settings',
    href: '/settings',
    permission: 'settings.view',
    icon: SettingsIcon,
    group: 'Outbound & Telemetry',
    keywords: 'configuration config',
  },
  {
    name: 'Users',
    href: '/users',
    permission: 'users.view',
    icon: Users,
    group: 'Access Control',
    keywords: 'accounts people staff',
  },
  {
    name: 'Roles & Permissions',
    href: '/roles',
    permission: 'roles.view',
    icon: ShieldCheck,
    group: 'Access Control',
    keywords: 'rbac access permission catalog',
  },
  {
    name: 'Security',
    href: '/security',
    permission: 'security.view',
    icon: KeyRound,
    group: 'Access Control',
    keywords: 'two-step 2fa mfa totp authenticator policy reset',
  },
  {
    name: 'Two-step sign-in (my account)',
    href: '/account/security',
    icon: KeyRound,
    group: 'Account',
    keywords: '2fa mfa totp authenticator qr recovery codes',
  },
  {
    name: 'Your sessions (my account)',
    href: '/account/sessions',
    icon: MonitorSmartphone,
    group: 'Account',
    keywords: 'sessions devices browsers sign out signed in logout',
  },
];
