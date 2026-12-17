'use client';

/**
 * Tenant form — the ONE set of organisation / workspace / administrator fields,
 * shared by the platform-admin "Provision Tenant" wizard (/tenants) and the
 * public self-serve registration (/register). Field names match the API DTOs
 * (ProvisionTenantSchema / RegisterSchema), and widths match the `tenants`
 * columns, so both flows validate the same way. Uniqueness (email, workspace
 * address) is always decided by the server; the address check here is advisory.
 */

import React, { useEffect, useId, useMemo, useState } from 'react';
import { Check, Eye, EyeOff, Loader2, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { rootDomainOf } from '@/lib/host';
import {
  EMAIL_RE,
  TENANT_LIMITS,
  emptyTenantForm,
  passwordScore,
  slugifyWorkspace,
  validateAdministrator,
  validateContact,
  validateOrganization,
  type TenantFormErrors,
  type TenantFormValues,
} from '@/lib/tenant-form-validation';

export {
  EMAIL_RE,
  TENANT_LIMITS,
  emptyTenantForm,
  passwordScore,
  slugifyWorkspace,
  validateAdministrator,
  validateContact,
  validateOrganization,
};
export type { TenantFormErrors, TenantFormValues };

type SetField = (k: keyof TenantFormValues, v: string) => void;

// ---------------------------------------------------------------------------
// Field primitive
// ---------------------------------------------------------------------------

export function TenantField({
  label,
  value,
  onChange,
  placeholder,
  hint,
  error,
  required,
  mono,
  type = 'text',
  autoComplete,
  maxLength,
  list,
  inputMode,
  className,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  mono?: boolean;
  type?: string;
  autoComplete?: string;
  maxLength?: number;
  list?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
  className?: string;
}) {
  const id = useId();
  const describedBy = error ? `${id}-err` : hint ? `${id}-hint` : undefined;
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-foreground">
        {label}
        {required && (
          <span className="ml-0.5 text-red-500" aria-hidden>
            *
          </span>
        )}
      </label>
      <Input
        id={id}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        maxLength={maxLength}
        list={list}
        inputMode={inputMode}
        required={required}
        aria-invalid={!!error}
        aria-describedby={describedBy}
        className={`h-10 bg-background ${mono ? 'font-mono text-xs' : ''} ${
          error ? 'border-red-500 focus-visible:ring-red-500' : ''
        }`}
      />
      {error ? (
        <p
          id={`${id}-err`}
          role="alert"
          className="mt-1 text-[11px] text-red-600 dark:text-red-400"
        >
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1 text-[11px] text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

/** Organisation identity. `showTenantCode` is the platform-admin-only override. */
export function OrganizationFields({
  f,
  set,
  errors = {},
  showTenantCode = false,
}: {
  f: TenantFormValues;
  set: SetField;
  errors?: TenantFormErrors;
  showTenantCode?: boolean;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <TenantField
        className="sm:col-span-2"
        label="Organization name"
        required
        value={f.organizationName}
        onChange={(v) => set('organizationName', v)}
        placeholder="Acme Manufacturing PLC"
        autoComplete="organization"
        maxLength={TENANT_LIMITS.organizationName}
        error={errors.organizationName}
      />
      {showTenantCode && (
        <TenantField
          label="Tenant code (optional)"
          value={f.tenantCode}
          onChange={(v) => set('tenantCode', v)}
          placeholder="auto-generated"
          mono
        />
      )}
      <TenantField
        label="Business type"
        value={f.businessType}
        onChange={(v) => set('businessType', v)}
        placeholder="Private limited company"
        maxLength={TENANT_LIMITS.businessType}
        error={errors.businessType}
      />
      <TenantField
        label="Industry"
        value={f.industry}
        onChange={(v) => set('industry', v)}
        placeholder="Manufacturing"
        maxLength={TENANT_LIMITS.industry}
        error={errors.industry}
      />
      <TenantField
        label="Registration number"
        value={f.registrationNumber}
        onChange={(v) => set('registrationNumber', v)}
        placeholder="Business licence / TIN"
        maxLength={TENANT_LIMITS.registrationNumber}
        error={errors.registrationNumber}
      />
      <TenantField
        label="Website"
        value={f.website}
        onChange={(v) => set('website', v)}
        placeholder="https://acme.com"
        type="url"
        inputMode="url"
        autoComplete="url"
        maxLength={TENANT_LIMITS.website}
        error={errors.website}
      />
    </div>
  );
}

/** Organisation contact details. Region / city / postal code go in the address. */
export function ContactFields({
  f,
  set,
  errors = {},
}: {
  f: TenantFormValues;
  set: SetField;
  errors?: TenantFormErrors;
}) {
  const currencies = useMemo(() => supportedValues('currency'), []);
  const listId = useId();
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <TenantField
        label="Organization email"
        value={f.orgEmail}
        onChange={(v) => set('orgEmail', v)}
        placeholder="hello@acme.com"
        type="email"
        autoComplete="email"
        maxLength={TENANT_LIMITS.orgEmail}
        error={errors.orgEmail}
      />
      <TenantField
        label="Phone"
        value={f.phone}
        onChange={(v) => set('phone', v)}
        placeholder="+251 11 000 0000"
        type="tel"
        autoComplete="tel"
        maxLength={TENANT_LIMITS.phone}
        error={errors.phone}
      />
      <TenantField
        label="Country"
        value={f.country}
        onChange={(v) => set('country', v)}
        placeholder="Ethiopia"
        autoComplete="country-name"
        maxLength={TENANT_LIMITS.country}
        error={errors.country}
      />
      <TenantField
        label="Currency"
        value={f.currency}
        onChange={(v) => set('currency', v.toUpperCase())}
        placeholder="ETB / USD"
        list={currencies.length ? listId : undefined}
        maxLength={TENANT_LIMITS.currency}
        error={errors.currency}
        mono
      />
      {currencies.length > 0 && (
        <datalist id={listId}>
          {currencies.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      )}
      <TenantField
        className="sm:col-span-2"
        label="Address"
        value={f.address}
        onChange={(v) => set('address', v)}
        placeholder="Street, city, region, postal code"
        hint="Include city, region and postal code."
        autoComplete="street-address"
        maxLength={TENANT_LIMITS.address}
        error={errors.address}
      />
    </div>
  );
}

export type AddressCheck =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'ok'; normalized: string }
  | { status: 'bad'; reason: string };

/** Suggests an address from the organisation name (server re-validates). */

/**
 * Workspace address (`{subdomain}.<root>`) with a debounced availability check
 * against the public API. Blank = the server generates one from the name.
 */
export function WorkspaceAddressField({
  value,
  onChange,
  onCheck,
  error,
  label = 'Workspace address',
}: {
  value: string;
  onChange: (v: string) => void;
  onCheck?: (c: AddressCheck) => void;
  error?: string;
  label?: string;
}) {
  const id = useId();
  const [rootDomain, setRootDomain] = useState('');
  const [check, setCheck] = useState<AddressCheck>({ status: 'idle' });

  useEffect(() => setRootDomain(rootDomainOf(window.location.host)), []);
  useEffect(() => onCheck?.(check), [check, onCheck]);

  useEffect(() => {
    const v = value.trim();
    if (!v) {
      setCheck({ status: 'idle' });
      return;
    }
    setCheck({ status: 'checking' });
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/public/subdomain-check?value=${encodeURIComponent(v)}`, {
          cache: 'no-store',
          signal: ctl.signal,
        });
        const d = (await res.json()) as {
          available: boolean;
          normalized: string | null;
          reason?: string;
        };
        if (d.available && d.normalized) setCheck({ status: 'ok', normalized: d.normalized });
        else
          setCheck({ status: 'bad', reason: d.reason || 'That workspace address is unavailable.' });
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') setCheck({ status: 'idle' });
      }
    }, 400);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [value]);

  const shown = error || (check.status === 'bad' ? check.reason : undefined);
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-foreground">
        {label}
      </label>
      <div
        className={`flex h-10 items-center rounded-md border bg-background shadow-sm focus-within:ring-1 ${
          shown ? 'border-red-500 focus-within:ring-red-500' : 'border-input focus-within:ring-ring'
        }`}
      >
        <input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value.toLowerCase())}
          placeholder="acme"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          maxLength={63}
          aria-invalid={!!shown}
          aria-describedby={`${id}-status`}
          className="h-full min-w-0 flex-1 rounded-l-md bg-transparent px-3 font-mono text-sm outline-none"
        />
        <span className="shrink-0 select-none pr-3 font-mono text-xs text-muted-foreground">
          .{rootDomain || '…'}
        </span>
      </div>
      <p
        id={`${id}-status`}
        aria-live="polite"
        className="mt-1 flex min-h-[16px] items-center gap-1 text-[11px]"
      >
        {check.status === 'checking' && (
          <span className="flex items-center gap-1 text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" /> Checking availability…
          </span>
        )}
        {check.status === 'ok' && !error && (
          <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
            <Check className="h-3 w-3" /> {check.normalized}.{rootDomain} is available
          </span>
        )}
        {shown && (
          <span className="flex items-center gap-1 text-red-600 dark:text-red-400" role="alert">
            <X className="h-3 w-3" /> {shown}
          </span>
        )}
        {check.status === 'idle' && !error && (
          <span className="text-muted-foreground">
            Leave blank to generate one from the organization name.
          </span>
        )}
      </p>
    </div>
  );
}

/** IANA time zone picker (browser list; falls back to free text). */
export function TimezoneField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (v: string) => void;
  error?: string;
}) {
  const id = useId();
  const zones = useMemo(() => {
    const all = supportedValues('timeZone');
    if (!all.length) return [];
    return all.includes('UTC') ? all : ['UTC', ...all];
  }, []);
  if (!zones.length) {
    return (
      <TenantField
        label="Time zone"
        value={value}
        onChange={onChange}
        placeholder="UTC / Africa/Addis_Ababa"
        error={error}
      />
    );
  }
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-foreground">
        Time zone
      </label>
      <select
        id={id}
        value={zones.includes(value) ? value : 'UTC'}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
        className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {zones.map((z) => (
          <option key={z} value={z}>
            {z.replace(/_/g, ' ')}
          </option>
        ))}
      </select>
      <p className="mt-1 text-[11px] text-muted-foreground">
        {error ??
          'Used for your workspace’s reports and schedules. Punch times are stored exactly as recorded.'}
      </p>
    </div>
  );
}

/**
 * The organisation's first administrator. `withPassword` (public registration)
 * adds password + confirmation; the admin flow invites by email instead.
 */
export function AdministratorFields({
  f,
  set,
  errors = {},
  password,
  confirm,
  onPassword,
  onConfirm,
  withPassword = false,
}: {
  f: TenantFormValues;
  set: SetField;
  errors?: TenantFormErrors;
  withPassword?: boolean;
  password?: string;
  confirm?: string;
  onPassword?: (v: string) => void;
  onConfirm?: (v: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <TenantField
        label="Administrator full name"
        required
        value={f.adminFullName}
        onChange={(v) => set('adminFullName', v)}
        placeholder="Jane Doe"
        autoComplete="name"
        maxLength={TENANT_LIMITS.adminFullName}
        error={errors.adminFullName}
      />
      <TenantField
        label="Administrator email"
        required
        value={f.adminEmail}
        onChange={(v) => set('adminEmail', v)}
        placeholder="admin@company.com"
        type="email"
        autoComplete={withPassword ? 'username' : 'off'}
        error={errors.adminEmail}
      />
      {withPassword && (
        <>
          <PasswordInput
            label="Password"
            value={password ?? ''}
            onChange={(v) => onPassword?.(v)}
            autoComplete="new-password"
            error={errors.password}
          />
          <PasswordInput
            label="Confirm password"
            value={confirm ?? ''}
            onChange={(v) => onConfirm?.(v)}
            autoComplete="new-password"
            error={errors.confirm}
          />
          <div className="sm:col-span-2">
            <PasswordStrength value={password ?? ''} />
          </div>
        </>
      )}
    </div>
  );
}

/** Password input with a show/hide toggle. */
export function PasswordInput({
  label,
  value,
  onChange,
  autoComplete,
  error,
  placeholder,
  id: givenId,
  inputRef,
  labelAction,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
  error?: string;
  placeholder?: string;
  id?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  /** Optional link shown at the right of the label (e.g. "Forgot password?"). */
  labelAction?: React.ReactNode;
}) {
  const autoId = useId();
  const id = givenId ?? autoId;
  const [show, setShow] = useState(false);
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <label htmlFor={id} className="block text-xs font-semibold text-foreground">
          {label}
        </label>
        {labelAction}
      </div>
      <div className="relative">
        <Input
          id={id}
          ref={inputRef}
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          placeholder={placeholder}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-err` : undefined}
          className={`h-10 bg-background pr-10 ${error ? 'border-red-500 focus-visible:ring-red-500' : ''}`}
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          aria-label={show ? 'Hide password' : 'Show password'}
          aria-pressed={show}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
      {error && (
        <p
          id={`${id}-err`}
          role="alert"
          className="mt-1 text-[11px] text-red-600 dark:text-red-400"
        >
          {error}
        </p>
      )}
    </div>
  );
}

/** Server rule: at least 8 characters. The meter only encourages better ones. */

export function PasswordStrength({ value }: { value: string }) {
  const score = passwordScore(value);
  const labels = ['At least 8 characters', 'Acceptable', 'Good', 'Strong', 'Very strong'];
  const colors = ['bg-muted', 'bg-amber-500', 'bg-lime-500', 'bg-emerald-500', 'bg-emerald-600'];
  return (
    <div aria-live="polite">
      <div className="flex gap-1" aria-hidden>
        {[1, 2, 3, 4].map((i) => (
          <span
            key={i}
            className={`h-1 flex-1 rounded-full transition-colors ${score >= i ? colors[score] : 'bg-muted'}`}
          />
        ))}
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">
        {value ? labels[score] : labels[0]} · a longer passphrase is stronger than symbols.
      </p>
    </div>
  );
}

/** Read-only summary used by both wizards' review step. */
export function TenantReview({
  f,
  workspace,
  extra = [],
  onEdit,
}: {
  f: TenantFormValues;
  workspace?: string;
  extra?: Array<[string, string]>;
  onEdit?: (section: 'organization' | 'contact' | 'workspace' | 'administrator') => void;
}) {
  const dash = (v: string) => v.trim() || '—';
  const sections: Array<{
    key: 'organization' | 'contact' | 'workspace' | 'administrator';
    title: string;
    rows: Array<[string, string]>;
  }> = [
    {
      key: 'organization',
      title: 'Organization',
      rows: [
        ['Name', dash(f.organizationName)],
        ['Business type', dash(f.businessType)],
        ['Industry', dash(f.industry)],
        ['Registration number', dash(f.registrationNumber)],
        ['Website', dash(f.website)],
      ],
    },
    {
      key: 'contact',
      title: 'Contact',
      rows: [
        ['Email', dash(f.orgEmail)],
        ['Phone', dash(f.phone)],
        ['Country', dash(f.country)],
        ['Currency', dash(f.currency)],
        ['Address', dash(f.address)],
      ],
    },
    {
      key: 'workspace',
      title: 'Workspace',
      rows: [
        ['Address', workspace || f.subdomain.trim() || 'Generated from the name'],
        ['Time zone', f.timezone || 'UTC'],
        ...extra,
      ],
    },
    {
      key: 'administrator',
      title: 'Administrator',
      rows: [
        ['Name', dash(f.adminFullName)],
        ['Email', dash(f.adminEmail)],
      ],
    },
  ];
  return (
    <div className="space-y-3">
      {sections.map((s) => (
        <div key={s.key} className="rounded-lg border border-border bg-background/60">
          <div className="flex items-center justify-between border-b border-border/60 px-3 py-2">
            <span className="text-xs font-semibold text-foreground">{s.title}</span>
            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(s.key)}
                className="rounded px-1.5 text-[11px] font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                Edit
              </button>
            )}
          </div>
          <dl className="divide-y divide-border/40 px-3">
            {s.rows.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 py-1.5">
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="break-all text-right text-xs font-medium text-foreground">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

function supportedValues(key: 'timeZone' | 'currency'): string[] {
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] })
      .supportedValuesOf;
    return fn ? fn(key) : [];
  } catch {
    return [];
  }
}
