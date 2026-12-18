'use client';

/**
 * Public organization registration — a guided version of the platform-admin
 * "Provision Tenant" wizard, built from the SAME tenant form components.
 *
 * Submits to the existing `POST /onboarding/register`, which creates the tenant,
 * its root organization and the first Tenant Admin in one transaction and emails
 * a verification link. Success is shown only after the server confirms.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  Globe2,
  Loader2,
  Lock,
  MailCheck,
  Phone,
  RotateCcw,
  UserCog,
  ClipboardCheck,
} from 'lucide-react';
import { PublicShell, SiteHeader } from '@/components/marketing/site-chrome';
import {
  AdministratorFields,
  ContactFields,
  OrganizationFields,
  TenantReview,
  TimezoneField,
  WorkspaceAddressField,
  emptyTenantForm,
  slugifyWorkspace,
  validateAdministrator,
  validateContact,
  validateOrganization,
  type AddressCheck,
  type TenantFormErrors,
  type TenantFormValues,
} from '@/components/tenant-form/tenant-form';
import { rootDomainOf } from '@/lib/host';

const STEPS = [
  { key: 'organization', title: 'Organization', desc: 'Who you are', icon: Building2 },
  { key: 'contact', title: 'Contact', desc: 'How to reach you', icon: Phone },
  { key: 'workspace', title: 'Workspace', desc: 'Address and time zone', icon: Globe2 },
  { key: 'administrator', title: 'Administrator', desc: 'Your sign-in', icon: UserCog },
  { key: 'review', title: 'Review', desc: 'Confirm and create', icon: ClipboardCheck },
] as const;
type StepKey = (typeof STEPS)[number]['key'];

/** Draft kept in this tab only (survives a refresh). Passwords are never stored. */
const DRAFT_KEY = 'techive.register.draft.v1';

/** API field → wizard step, for placing server validation errors. */
const FIELD_STEP: Record<string, StepKey> = {
  organizationName: 'organization',
  businessType: 'organization',
  industry: 'organization',
  registrationNumber: 'organization',
  website: 'organization',
  orgEmail: 'contact',
  phone: 'contact',
  country: 'contact',
  address: 'contact',
  currency: 'contact',
  subdomain: 'workspace',
  timezone: 'workspace',
  adminFullName: 'administrator',
  adminEmail: 'administrator',
  password: 'administrator',
};

type Done = { organization: string; email: string; workspace: string };
type Phase =
  { kind: 'loading' } | { kind: 'closed' } | { kind: 'form' } | { kind: 'done'; result: Done };

export default function RegisterPage() {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [step, setStep] = useState(0);
  const [f, setF] = useState<TenantFormValues>(() => emptyTenantForm('UTC'));
  const [subTouched, setSubTouched] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<TenantFormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [addressCheck, setAddressCheck] = useState<AddressCheck>({ status: 'idle' });
  const inFlight = useRef(false);
  // True once the saved draft (if any) has been restored. Until then the
  // address suggestion and draft saving stay off, so neither overwrites it.
  const [restored, setRestored] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  // Registration switch (Platform → Settings) + restore an interrupted draft.
  useEffect(() => {
    let tz = 'UTC';
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      /* keep UTC */
    }
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw) as {
          f?: Partial<TenantFormValues>;
          step?: number;
          subTouched?: boolean;
        };
        setF({ ...emptyTenantForm(tz), ...(d.f ?? {}) });
        setStep(Math.min(Math.max(d.step ?? 0, 0), STEPS.length - 2));
        setSubTouched(!!d.subTouched);
      } else {
        setF(emptyTenantForm(tz));
      }
    } catch {
      setF(emptyTenantForm(tz));
    }
    setRestored(true);
    fetch('/api/onboarding/registration-status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { open: true }))
      .then((d: { open?: boolean }) =>
        setPhase(d.open === false ? { kind: 'closed' } : { kind: 'form' }),
      )
      // If the check itself fails, show the form: the server still enforces it.
      .catch(() => setPhase({ kind: 'form' }));
  }, []);

  // Persist the draft (never the password) while the form is in progress.
  useEffect(() => {
    if (phase.kind !== 'form' || !restored) return;
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ f, step, subTouched }));
    } catch {
      /* storage unavailable — fine */
    }
  }, [f, step, subTouched, phase.kind, restored]);

  // Suggest a workspace address from the organization name until edited.
  useEffect(() => {
    if (!restored || subTouched) return;
    setF((s) => ({ ...s, subdomain: slugifyWorkspace(s.organizationName) }));
  }, [f.organizationName, subTouched, restored]);

  // Move focus to the step heading on navigation (not on first paint).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
    document.getElementById('mk-scroll')?.scrollTo({ top: 0, behavior: 'auto' });
  }, [step]);

  const set = useCallback((k: keyof TenantFormValues, v: string) => {
    setF((s) => ({ ...s, [k]: v }));
    setErrors((e) => ({ ...e, [k]: undefined }));
    setFormError(null);
  }, []);

  const stepErrors = useCallback(
    (i: number): TenantFormErrors => {
      const key = STEPS[i]!.key;
      if (key === 'organization') return validateOrganization(f);
      if (key === 'contact') return validateContact(f);
      if (key === 'workspace') {
        if (addressCheck.status === 'bad') return { subdomain: addressCheck.reason };
        return {};
      }
      if (key === 'administrator') {
        const e: TenantFormErrors = { ...validateAdministrator(f) };
        if (password.length < 8) e.password = 'Use at least 8 characters.';
        else if (password.length > 128) e.password = 'Use 128 characters or fewer.';
        if (!e.password && confirm !== password) e.confirm = 'Passwords do not match.';
        return e;
      }
      return {};
    },
    [f, password, confirm, addressCheck],
  );

  const goNext = () => {
    const e = stepErrors(step);
    setErrors(e);
    if (Object.keys(e).length > 0) {
      focusFirstError();
      return;
    }
    if (STEPS[step]!.key === 'workspace' && addressCheck.status === 'checking') {
      setFormError('Still checking the workspace address — one moment.');
      return;
    }
    setFormError(null);
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const goTo = (key: StepKey) => {
    const target = STEPS.findIndex((s) => s.key === key);
    // Allow jumping back freely; forward only through valid steps.
    if (target <= step) return setStep(target);
    for (let i = step; i < target; i++) {
      const e = stepErrors(i);
      if (Object.keys(e).length) {
        setErrors(e);
        setStep(i);
        return;
      }
    }
    setStep(target);
  };

  const submit = async () => {
    if (inFlight.current) return; // duplicate-submission guard
    // Re-validate everything before sending.
    for (let i = 0; i < STEPS.length - 1; i++) {
      const e = stepErrors(i);
      if (Object.keys(e).length) {
        setErrors(e);
        setStep(i);
        return;
      }
    }
    inFlight.current = true;
    setSubmitting(true);
    setFormError(null);
    try {
      const body = {
        organizationName: f.organizationName.trim(),
        businessType: f.businessType.trim() || undefined,
        industry: f.industry.trim() || undefined,
        registrationNumber: f.registrationNumber.trim() || undefined,
        website: f.website.trim() || undefined,
        orgEmail: f.orgEmail.trim() || undefined,
        phone: f.phone.trim() || undefined,
        country: f.country.trim() || undefined,
        address: f.address.trim() || undefined,
        currency: f.currency.trim() || undefined,
        subdomain: f.subdomain.trim() || undefined,
        timezone: f.timezone || 'UTC',
        adminFullName: f.adminFullName.trim(),
        adminEmail: f.adminEmail.trim(),
        password,
      };
      const res = await fetch('/api/onboarding/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        email?: string;
        workspace?: string;
        error?: { code?: string; message?: string };
        message?: string;
      };
      if (!res.ok || !data.ok) {
        handleServerError(
          res.status,
          data?.error?.message || data?.message || '',
          data?.error?.code,
        );
        return;
      }
      try {
        sessionStorage.removeItem(DRAFT_KEY);
      } catch {
        /* ignore */
      }
      setPassword('');
      setConfirm('');
      setPhase({
        kind: 'done',
        result: {
          organization: body.organizationName,
          email: data.email || body.adminEmail,
          workspace: data.workspace || body.subdomain || '',
        },
      });
    } catch {
      setFormError(
        'We could not reach the server, so your organization was not created yet. Check your connection and try again. Your details are kept.',
      );
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const handleServerError = (status: number, message: string, code?: string) => {
    if (status === 403 && (code === 'REGISTRATION_CLOSED' || /closed/i.test(message))) {
      setPhase({ kind: 'closed' });
      return;
    }
    if (status === 429) {
      setFormError('Too many attempts from this network. Please wait a minute and try again.');
      return;
    }
    // Field-level validation from the API: "Validation failed: path: msg; path: msg".
    const fieldErrs: TenantFormErrors = {};
    const m = /^Validation failed:\s*(.*)$/i.exec(message);
    if (m) {
      for (const part of m[1]!.split(';')) {
        const [path, ...rest] = part.split(':');
        const key = (path ?? '').trim() as keyof TenantFormErrors;
        if (key in FIELD_STEP) fieldErrs[key] = rest.join(':').trim();
      }
    } else if (/account with this email/i.test(message)) {
      fieldErrs.adminEmail =
        'This email already has an account. If you just registered, check your inbox for the verification link — or sign in.';
    } else if (/workspace address/i.test(message)) {
      fieldErrs.subdomain = message;
    } else if (/time zone/i.test(message)) {
      fieldErrs.timezone = message;
    } else if (/password/i.test(message)) {
      fieldErrs.password = message;
    }
    const keys = Object.keys(fieldErrs);
    if (keys.length) {
      setErrors(fieldErrs);
      const firstStep = Math.min(
        ...keys.map((k) => STEPS.findIndex((s) => s.key === FIELD_STEP[k])),
      );
      setStep(firstStep >= 0 ? firstStep : step);
      return;
    }
    setFormError(message || 'Registration failed. Nothing was created — please try again.');
  };

  const focusFirstError = () =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
    );

  // ---------------------------------------------------------------------------

  if (phase.kind === 'done') return <Success result={phase.result} />;

  const current = STEPS[step]!;
  const progress = ((step + 1) / STEPS.length) * 100;

  return (
    <PublicShell>
      <SiteHeader variant="minimal" hideRegister />
      <main id="main" className="mx-auto w-full max-w-6xl px-5 pb-20 pt-6 sm:px-6 lg:pt-10">
        {phase.kind === 'loading' ? (
          <div className="flex min-h-[50vh] items-center justify-center text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" aria-label="Loading" />
          </div>
        ) : phase.kind === 'closed' ? (
          <Closed />
        ) : (
          <div className="grid gap-8 lg:grid-cols-[280px_1fr] lg:gap-12">
            {/* Step rail */}
            <aside className="lg:sticky lg:top-24 lg:self-start">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-primary">
                Register your organization
              </p>
              <h1 className="mt-2 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                Create your workspace
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                About five minutes. You will become the workspace’s first administrator.
              </p>

              {/* Mobile progress */}
              <div className="mt-6 lg:hidden">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-foreground">
                    Step {step + 1} of {STEPS.length} · {current.title}
                  </span>
                  <span className="text-muted-foreground">{Math.round(progress)}%</span>
                </div>
                <div
                  className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
                  role="progressbar"
                  aria-valuemin={1}
                  aria-valuemax={STEPS.length}
                  aria-valuenow={step + 1}
                  aria-label="Registration progress"
                >
                  <div
                    className="h-full rounded-full bg-primary transition-[width] duration-500"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              </div>

              {/* Desktop step list */}
              <ol className="mt-8 hidden space-y-1 lg:block" aria-label="Registration steps">
                {STEPS.map((s, i) => {
                  const state = i < step ? 'done' : i === step ? 'current' : 'todo';
                  return (
                    <li key={s.key}>
                      <button
                        type="button"
                        onClick={() => goTo(s.key)}
                        aria-current={state === 'current' ? 'step' : undefined}
                        className={`group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          state === 'current'
                            ? 'bg-card shadow-sm ring-1 ring-border'
                            : 'hover:bg-accent'
                        }`}
                      >
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-semibold transition-colors ${
                            state === 'done'
                              ? 'bg-primary text-primary-foreground'
                              : state === 'current'
                                ? 'bg-primary/12 text-primary ring-1 ring-primary/30'
                                : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          {state === 'done' ? (
                            <Check className="h-4 w-4" />
                          ) : (
                            <s.icon className="h-4 w-4" />
                          )}
                        </span>
                        <span>
                          <span
                            className={`block text-sm font-semibold ${state === 'todo' ? 'text-muted-foreground' : 'text-foreground'}`}
                          >
                            {s.title}
                          </span>
                          <span className="block text-xs text-muted-foreground">{s.desc}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>

              <p className="mt-8 hidden items-start gap-2 text-xs text-muted-foreground lg:flex">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                Your organization gets its own isolated workspace. Your password is stored only as a
                salted hash.
              </p>
            </aside>

            {/* Step card */}
            <section aria-labelledby="step-heading">
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  if (current.key === 'review') void submit();
                  else goNext();
                }}
                className="mk-frame overflow-hidden"
              >
                <div className="border-b border-border/70 px-5 py-5 sm:px-8">
                  <p className="text-xs font-medium text-muted-foreground">
                    Step {step + 1} of {STEPS.length}
                  </p>
                  <h2
                    id="step-heading"
                    ref={headingRef}
                    tabIndex={-1}
                    className="mt-1 text-xl font-semibold tracking-tight text-foreground focus:outline-none"
                  >
                    {STEP_COPY[current.key].title}
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {STEP_COPY[current.key].body}
                  </p>
                </div>

                <div
                  key={current.key}
                  className="px-5 py-6 animate-in fade-in slide-in-from-right-2 duration-300 sm:px-8"
                >
                  {current.key === 'organization' && (
                    <OrganizationFields f={f} set={set} errors={errors} />
                  )}
                  {current.key === 'contact' && <ContactFields f={f} set={set} errors={errors} />}
                  {current.key === 'workspace' && (
                    <div className="space-y-5">
                      <WorkspaceAddressField
                        value={f.subdomain}
                        onChange={(v) => {
                          setSubTouched(true);
                          set('subdomain', v);
                        }}
                        onCheck={setAddressCheck}
                        error={errors.subdomain}
                      />
                      <WorkspacePreview
                        subdomain={
                          addressCheck.status === 'ok' ? addressCheck.normalized : f.subdomain
                        }
                      />
                      <TimezoneField
                        value={f.timezone}
                        onChange={(v) => set('timezone', v)}
                        error={errors.timezone}
                      />
                    </div>
                  )}
                  {current.key === 'administrator' && (
                    <div className="space-y-4">
                      <div className="flex gap-3 rounded-xl border border-primary/20 bg-primary/5 p-3.5 text-sm text-foreground">
                        <UserCog className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                        <p>
                          This account becomes the workspace’s <strong>Tenant Admin</strong>: it can
                          invite colleagues, assign roles, connect devices and set up integrations.
                        </p>
                      </div>
                      <AdministratorFields
                        withPassword
                        f={f}
                        set={set}
                        errors={errors}
                        password={password}
                        confirm={confirm}
                        onPassword={(v) => {
                          setPassword(v);
                          setErrors((e) => ({ ...e, password: undefined }));
                        }}
                        onConfirm={(v) => {
                          setConfirm(v);
                          setErrors((e) => ({ ...e, confirm: undefined }));
                        }}
                      />
                    </div>
                  )}
                  {current.key === 'review' && (
                    <div className="space-y-5">
                      <TenantReview
                        f={f}
                        workspace={workspaceLabel(f.subdomain, addressCheck)}
                        onEdit={(s) => goTo(s)}
                      />
                      <div className="rounded-xl border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
                        <p className="font-semibold text-foreground">
                          What happens when you continue
                        </p>
                        <ul className="mt-2 list-disc space-y-1 pl-5">
                          <li>
                            Your workspace, its organization and your administrator account are
                            created together, or not at all.
                          </li>
                          <li>
                            We email{' '}
                            <span className="font-medium text-foreground">
                              {f.adminEmail.trim()}
                            </span>{' '}
                            a verification link. The workspace activates when you click it.
                          </li>
                        </ul>
                      </div>
                    </div>
                  )}

                  {formError && (
                    <p
                      role="alert"
                      className="mt-5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-sm text-red-700 dark:text-red-300"
                    >
                      {formError}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-border/70 bg-muted/30 px-5 py-4 sm:px-8">
                  <button
                    type="button"
                    onClick={() => setStep((s) => Math.max(0, s - 1))}
                    disabled={step === 0 || submitting}
                    className="inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:invisible"
                  >
                    <ArrowLeft className="h-4 w-4" /> Back
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    aria-busy={submitting}
                    className="group inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground shadow-md transition-all hover:shadow-lg hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" /> Creating your workspace…
                      </>
                    ) : current.key === 'review' ? (
                      <>
                        Create workspace <Check className="h-4 w-4" />
                      </>
                    ) : (
                      <>
                        Continue
                        <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                      </>
                    )}
                  </button>
                </div>
              </form>
              <p className="mt-5 text-center text-sm text-muted-foreground">
                Already have an account?{' '}
                <Link href="/login" className="font-semibold text-primary hover:underline">
                  Sign in
                </Link>
              </p>
            </section>
          </div>
        )}
      </main>
    </PublicShell>
  );
}

const STEP_COPY: Record<StepKey, { title: string; body: string }> = {
  organization: {
    title: 'Tell us about your organization',
    body: 'Only the name is required. The rest appears on your organization profile and can be changed later.',
  },
  contact: {
    title: 'How can we reach your organization?',
    body: 'Optional. Put city, region and postal code in the address.',
  },
  workspace: {
    title: 'Choose your workspace address',
    body: 'Your team signs in here. Choose it carefully: it is part of every link you share.',
  },
  administrator: {
    title: 'Create the administrator account',
    body: 'Use your work email. We will send the verification link there.',
  },
  review: {
    title: 'Review and create',
    body: 'Check everything below. Use Edit to change a section.',
  },
};

function workspaceLabel(subdomain: string, check: AddressCheck): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const root = rootDomainOf(window.location.host);
  const label = check.status === 'ok' ? check.normalized : subdomain.trim();
  return label ? `${label}.${root}` : undefined;
}

function WorkspacePreview({ subdomain }: { subdomain: string }) {
  const [root, setRoot] = useState('');
  useEffect(() => setRoot(rootDomainOf(window.location.host)), []);
  const label = subdomain.trim() || 'your-organization';
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-background">
      <div className="flex items-center gap-2 border-b border-border/70 bg-muted/40 px-3 py-2">
        <span className="flex gap-1.5" aria-hidden>
          <span className="h-2 w-2 rounded-full bg-[#ff5f57]/70" />
          <span className="h-2 w-2 rounded-full bg-[#febc2e]/70" />
          <span className="h-2 w-2 rounded-full bg-[#28c840]/70" />
        </span>
        <span className="mx-auto truncate rounded-md bg-card px-3 py-0.5 font-mono text-[11px] text-foreground">
          <Lock className="mr-1 inline h-3 w-3 text-muted-foreground" />
          {label}.{root || '…'}
        </span>
      </div>
      <p className="px-4 py-3 text-xs text-muted-foreground">
        Your team’s sign-in page. Other organizations’ workspaces are completely separate.
      </p>
    </div>
  );
}

function Closed() {
  return (
    <div className="mx-auto max-w-lg py-16 text-center">
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-muted text-foreground">
        <Lock className="h-5 w-5" />
      </span>
      <h1 className="mt-5 text-2xl font-semibold tracking-tight text-foreground">
        Registration is currently closed
      </h1>
      <p className="mt-3 text-sm text-muted-foreground">
        New organizations can’t sign up on their own right now. If your organization already has a
        workspace, sign in. Otherwise, contact the platform team to have one set up for you.
      </p>
      <Link
        href="/login"
        className="mt-6 inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground shadow-md hover:brightness-110"
      >
        Sign in <ArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

function Success({ result }: { result: Done }) {
  const [resend, setResend] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [root, setRoot] = useState('');
  useEffect(() => setRoot(rootDomainOf(window.location.host)), []);
  const workspaceHost = result.workspace && root ? `${result.workspace}.${root}` : '';
  const signInHref = useMemo(() => {
    if (!workspaceHost || typeof window === 'undefined') return '/login';
    const port = window.location.port ? `:${window.location.port}` : '';
    return `${window.location.protocol}//${workspaceHost}${port}/login`;
  }, [workspaceHost]);

  const doResend = async () => {
    setResend('sending');
    try {
      await fetch('/api/onboarding/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: result.email }),
      });
    } catch {
      /* generic response either way */
    }
    setResend('sent');
  };

  return (
    <PublicShell>
      <SiteHeader variant="minimal" hideRegister />
      <main id="main" className="mx-auto w-full max-w-2xl px-5 pb-20 pt-10 sm:px-6 sm:pt-16">
        <div className="mk-frame overflow-hidden animate-in fade-in zoom-in-[0.98] duration-500">
          <div className="relative isolate px-6 pb-8 pt-10 text-center sm:px-10">
            <div className="mk-dots pointer-events-none absolute inset-0 -z-10 opacity-60 [mask-image:radial-gradient(ellipse_at_top,black,transparent_70%)]" />
            <span className="relative mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-lg">
              <span
                className="mk-pulse-ring absolute inset-0 rounded-2xl bg-primary/40"
                aria-hidden
              />
              <MailCheck className="relative h-6 w-6" />
            </span>
            <h1 className="mt-6 text-balance text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              {result.organization} is registered
            </h1>
            <p className="mx-auto mt-3 max-w-md text-sm text-muted-foreground">
              One step left: verify your email to activate the workspace. We sent a link to{' '}
              <span className="font-semibold text-foreground">{result.email}</span>.
            </p>
          </div>

          <dl className="mx-6 grid gap-px overflow-hidden rounded-xl border border-border bg-border text-sm sm:mx-10 sm:grid-cols-2">
            <div className="bg-card p-4">
              <dt className="text-xs text-muted-foreground">Workspace</dt>
              <dd className="mt-1 break-all font-mono text-[13px] font-medium text-foreground">
                {workspaceHost || 'Generated from your organization name'}
              </dd>
            </div>
            <div className="bg-card p-4">
              <dt className="text-xs text-muted-foreground">Status</dt>
              <dd className="mt-1 flex items-center gap-1.5 font-medium text-foreground">
                <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden /> Awaiting email
                verification
              </dd>
            </div>
          </dl>

          <ol className="mx-6 mt-6 space-y-3 sm:mx-10">
            {[
              [
                'Open the email from Techive Attendance',
                'Check spam if it isn’t in your inbox within a few minutes.',
              ],
              [
                'Click the verification link',
                'It expires in 24 hours. This activates your workspace.',
              ],
              [
                'Sign in at your workspace address',
                'Then connect your first device and integration.',
              ],
            ].map(([t, d], i) => (
              <li key={t} className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/12 text-xs font-semibold text-primary">
                  {i + 1}
                </span>
                <span>
                  <span className="block text-sm font-semibold text-foreground">{t}</span>
                  <span className="block text-xs text-muted-foreground">{d}</span>
                </span>
              </li>
            ))}
          </ol>

          <div className="mt-8 flex flex-col gap-3 border-t border-border/70 bg-muted/30 px-6 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-10">
            <button
              type="button"
              onClick={doResend}
              disabled={resend !== 'idle'}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl px-3 text-sm font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-70"
            >
              {resend === 'sending' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : resend === 'sent' ? (
                <Check className="h-4 w-4 text-emerald-600" />
              ) : (
                <RotateCcw className="h-4 w-4" />
              )}
              {resend === 'sent' ? 'If needed, a new link was sent' : 'Resend the email'}
            </button>
            <a
              href={signInHref}
              className="group inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground shadow-md transition-all hover:shadow-lg hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              Go to your sign-in page
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </a>
          </div>
        </div>
      </main>
    </PublicShell>
  );
}
