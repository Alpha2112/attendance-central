'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  UserPlus,
  Search,
  KeyRound,
  Trash2,
  Pencil,
  ShieldCheck,
  Power,
  Loader2,
  X,
  CheckCircle2,
  AlertCircle,
  Lock,
  ShieldAlert,
  ArrowUpRight,
} from 'lucide-react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth';
import { Can } from '@/components/can';
import { useEntitlements, SUSPENDED_LOCK_TITLE } from '@/lib/entitlements';
import {
  RestrictionNotice,
  restrictionFromError,
  type Restriction,
} from '@/components/feature-gate';

/** An API failure: a decoded subscription restriction, or a plain message. */
class ApiError extends Error {
  constructor(
    message: string,
    public readonly restriction: Restriction | null,
  ) {
    super(message);
  }
}

/** Throws an ApiError for a non-OK response (subscription 403s are decoded). */
async function ensureOk(res: Response, fallback: string): Promise<void> {
  if (res.ok) return;
  const body = await res.json().catch(() => null);
  const restriction = restrictionFromError(body);
  throw new ApiError(
    restriction?.message ?? body?.error?.message ?? body?.message ?? fallback,
    restriction,
  );
}

interface RoleLite {
  id: number;
  code: string;
  name: string;
}
interface UserRow {
  id: number;
  email: string;
  fullName: string;
  status: string;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  mfaEnabled?: boolean;
  roles: RoleLite[];
  createdAt: string;
}

type Toast = { text: string; type: 'success' | 'error' };

function initials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
}

function Overlay({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  // Side-drawer chrome: Escape closes it and the body scroll is locked while open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="relative h-full w-full max-w-lg bg-card border-l border-border shadow-2xl overflow-y-auto p-5 animate-in slide-in-from-right-[100%] duration-300 ease-out"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

export default function UsersPage() {
  const { user: me, can } = useAuth();
  const ent = useEntitlements();
  // Plan state for user writes (the backend is authoritative). Tenants are
  // blocked; a platform admin in a workspace may act past the plan — the API
  // allows it and writes a SUBSCRIPTION_OVERRIDE audit entry.
  const planExpired = !ent.isActive;
  const seatCapReached = ent.limitReached('users');
  const addBlockReason: 'expired' | 'limit' | null = planExpired
    ? 'expired'
    : seatCapReached
      ? 'limit'
      : null;
  const addBlocked = addBlockReason != null && !ent.isPlatform;
  // Expired: create / edit / activate / assign roles are blocked; access
  // removal (deactivate, reset password, delete) stays available.
  const writesBlocked = planExpired && !ent.isPlatform;
  const addBlockedTitle =
    addBlockReason === 'expired'
      ? ent.isSuspended
        ? SUSPENDED_LOCK_TITLE
        : 'Your subscription has expired — renew to add users'
      : `User limit reached (${ent.usageFor('users') ?? '?'}/${ent.limitFor('users') ?? '?'}) — upgrade to add more`;
  const expiredTitle = ent.isSuspended
    ? SUSPENDED_LOCK_TITLE
    : 'Your subscription has expired — renew to make this change';
  const [formRestriction, setFormRestriction] = useState<Restriction | null>(null);
  // "Assign roles" opened by someone without users.edit → roles-only form.
  const [rolesOnly, setRolesOnly] = useState(false);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [toast, setToast] = useState<Toast | null>(null);

  const [editing, setEditing] = useState<UserRow | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    fullName: '',
    email: '',
    password: '',
    status: 'ACTIVE',
    roleIds: [] as number[],
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [resetFor, setResetFor] = useState<UserRow | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [deleteFor, setDeleteFor] = useState<UserRow | null>(null);

  const flash = (text: string, type: Toast['type']) => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3500);
  };

  const load = useCallback(async () => {
    try {
      const [uRes, rRes] = await Promise.all([
        fetch('/api/users', { cache: 'no-store' }),
        fetch('/api/roles', { cache: 'no-store' }),
      ]);
      if (uRes.ok) setUsers(await uRes.json());
      if (rRes.ok) {
        const data = await rRes.json();
        setRoles(
          data.map((r: { id: number; code: string; name: string }) => ({
            id: r.id,
            code: r.code,
            name: r.name,
          })),
        );
      }
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setRolesOnly(false);
    setForm({ fullName: '', email: '', password: '', status: 'ACTIVE', roleIds: [] });
    setFormError(null);
    setFormRestriction(null);
    setShowForm(true);
  };
  const openEdit = (u: UserRow, opts: { rolesOnly?: boolean } = {}) => {
    setEditing(u);
    setRolesOnly(!!opts.rolesOnly);
    setFormRestriction(null);
    setForm({
      fullName: u.fullName,
      email: u.email,
      password: '',
      status: u.status,
      roleIds: u.roles.map((r) => r.id),
    });
    setFormError(null);
    setShowForm(true);
  };

  const toggleRole = (id: number) =>
    setForm((f) => ({
      ...f,
      roleIds: f.roleIds.includes(id) ? f.roleIds.filter((r) => r !== id) : [...f.roleIds, id],
    }));

  const submitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormRestriction(null);
    setSaving(true);
    let profileSaved = false;
    try {
      if (editing) {
        if (!rolesOnly) {
          const res = await fetch(`/api/users/${editing.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fullName: form.fullName,
              email: form.email,
              status: form.status,
            }),
          });
          await ensureOk(res, 'Update failed.');
          profileSaved = true;
        }
        if (can('users.assign_roles')) {
          const res = await fetch(`/api/users/${editing.id}/roles`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ roleIds: form.roleIds }),
          });
          await ensureOk(res, 'Role update failed.');
        }
        flash(rolesOnly ? 'Roles updated.' : 'User updated.', 'success');
      } else {
        const res = await fetch('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(form),
        });
        await ensureOk(res, 'Create failed.');
        flash('User created. They must change their password on first login.', 'success');
        void ent.refresh(); // seat usage changed
      }
      setShowForm(false);
      await load();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Something went wrong.';
      if (err instanceof ApiError && err.restriction) setFormRestriction(err.restriction);
      else
        setFormError(
          // The profile saved but the roles didn't — say so instead of "updated".
          profileSaved ? `Profile saved, but roles were not updated: ${msg}` : msg,
        );
      if (profileSaved) await load();
    } finally {
      setSaving(false);
    }
  };

  const doReset = async () => {
    if (!resetFor) return;
    try {
      const res = await fetch(`/api/users/${resetFor.id}/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: resetPassword }),
      });
      await ensureOk(res, 'Reset failed.');
      flash(`Password reset for ${resetFor.fullName}.`, 'success');
      setResetFor(null);
      setResetPassword('');
    } catch (err: unknown) {
      flash(err instanceof Error ? err.message : 'Reset failed.', 'error');
    }
  };

  const toggleStatus = async (u: UserRow) => {
    try {
      const res = await fetch(`/api/users/${u.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: u.status !== 'ACTIVE' }),
      });
      await ensureOk(res, 'Update failed.');
      flash(`${u.fullName} ${u.status === 'ACTIVE' ? 'deactivated' : 'activated'}.`, 'success');
      await load();
    } catch (err: unknown) {
      flash(err instanceof Error ? err.message : 'Update failed.', 'error');
    }
  };

  const doDelete = async () => {
    if (!deleteFor) return;
    try {
      const res = await fetch(`/api/users/${deleteFor.id}`, { method: 'DELETE' });
      await ensureOk(res, 'Delete failed.');
      flash(`${deleteFor.fullName} deleted.`, 'success');
      setDeleteFor(null);
      void ent.refresh(); // seat usage changed
      await load();
    } catch (err: unknown) {
      flash(err instanceof Error ? err.message : 'Delete failed.', 'error');
    }
  };

  const filtered = users.filter(
    (u) =>
      !query ||
      u.fullName.toLowerCase().includes(query.toLowerCase()) ||
      u.email.toLowerCase().includes(query.toLowerCase()),
  );

  const inputCls = 'w-full h-10 rounded-lg border border-border bg-background px-3 text-sm';

  return (
    <div className="max-w-7xl mx-auto space-y-6 pb-12">
      {toast && (
        <div
          className={`fixed top-5 right-5 z-[60] flex items-center gap-2 rounded-lg border px-4 py-2.5 text-xs shadow-lg ${
            toast.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
              : 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4" />
          ) : (
            <AlertCircle className="h-4 w-4" />
          )}
          {toast.text}
        </div>
      )}

      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
            Users Management
            <span className="text-sm font-normal text-muted-foreground">{users.length}</span>
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Manage application users, their status, and assigned roles.
          </p>
        </div>
        <Can perm="users.create">
          <button
            onClick={openCreate}
            disabled={addBlocked}
            title={
              addBlocked
                ? addBlockedTitle
                : addBlockReason && ent.isPlatform
                  ? `Admin override: ${addBlockedTitle.split(' — ')[0]} — this action will be audited`
                  : undefined
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 h-9 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {addBlocked ? (
              <Lock className="h-4 w-4" />
            ) : addBlockReason && ent.isPlatform ? (
              <ShieldAlert className="h-4 w-4" />
            ) : (
              <UserPlus className="h-4 w-4" />
            )}{' '}
            Add New User
          </button>
        </Can>
      </div>

      {/* Plan seats — values come from the plan, never hardcoded */}
      {ent.loaded &&
        ent.entitlements?.hasSubscription &&
        (() => {
          const used = ent.usageFor('users');
          const limit = ent.limitFor('users');
          const over = limit != null && used != null && used > limit;
          return (
            <div
              className={`rounded-lg border px-3.5 py-2.5 text-xs flex flex-wrap items-center gap-x-5 gap-y-1.5 ${
                planExpired
                  ? 'border-danger-500/40 bg-danger-500/5'
                  : seatCapReached
                    ? 'border-amber-500/40 bg-amber-500/5'
                    : 'border-border bg-card'
              }`}
              role="status"
            >
              <span className="font-semibold text-foreground">
                {ent.entitlements?.planName ?? ent.entitlements?.planCode ?? 'Plan'}
              </span>
              <span className="text-muted-foreground">
                User seats{' '}
                <strong className="text-foreground font-mono">
                  {used ?? '—'} / {limit == null ? 'Unlimited' : limit}
                </strong>
              </span>
              <span className="text-muted-foreground">
                Inactive users count; platform administrators don’t.
              </span>
              {planExpired ? (
                <span className="text-danger-600 dark:text-danger-400 font-medium">
                  {ent.isSuspended ? 'Workspace suspended' : 'Subscription expired'} — you can still
                  deactivate, reset or remove users.
                </span>
              ) : over ? (
                <span className="text-amber-600 dark:text-amber-400 font-medium">
                  Over your plan limit — existing users keep working; new users are blocked.
                </span>
              ) : seatCapReached ? (
                <span className="text-amber-600 dark:text-amber-400 font-medium">
                  User limit reached.
                </span>
              ) : null}
              {(planExpired || seatCapReached) && (
                <Link
                  href="/billing"
                  className="ml-auto inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                >
                  {planExpired ? 'Renew subscription' : 'Upgrade plan'}
                  <ArrowUpRight className="h-3 w-3" />
                </Link>
              )}
            </div>
          );
        })()}

      <div className="relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name or email…"
          className="w-full h-10 rounded-lg border border-border bg-background pl-9 pr-3 text-sm"
        />
      </div>

      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border/80 bg-muted/20 text-xs text-muted-foreground">
              <th className="text-left font-semibold px-4 py-3">Name</th>
              <th className="text-left font-semibold px-4 py-3">Roles</th>
              <th className="text-left font-semibold px-4 py-3">Status</th>
              <th className="text-left font-semibold px-4 py-3">Two-step</th>
              <th className="text-left font-semibold px-4 py-3">Last Login</th>
              <th className="text-right font-semibold px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-16 text-center text-muted-foreground">
                  <Loader2 className="h-5 w-5 animate-spin mx-auto" />
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-16 text-center text-muted-foreground text-xs">
                  No users found.
                </td>
              </tr>
            ) : (
              filtered.map((u) => (
                <tr key={u.id} className="border-b border-border/40 hover:bg-muted/20">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <div className="h-9 w-9 rounded-full bg-primary/10 text-primary flex items-center justify-center text-xs font-semibold">
                        {initials(u.fullName)}
                      </div>
                      <div>
                        <div className="font-semibold text-foreground flex items-center gap-1.5">
                          {u.fullName}
                          {me?.id === u.id && (
                            <span className="text-[10px] text-muted-foreground font-normal">
                              (you)
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground">{u.email}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {u.roles.length === 0 ? (
                        <span className="text-xs text-muted-foreground">—</span>
                      ) : (
                        u.roles.map((r) => (
                          <span
                            key={r.id}
                            className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-foreground"
                          >
                            {r.name}
                          </span>
                        ))
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                        u.status === 'ACTIVE'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-muted-foreground'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          u.status === 'ACTIVE' ? 'bg-emerald-500' : 'bg-muted-foreground'
                        }`}
                      />
                      {u.status === 'ACTIVE' ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {u.mfaEnabled ? (
                      <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-600">
                        On
                      </span>
                    ) : (
                      <span className="text-muted-foreground">Off</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">
                    {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : 'Never'}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-1 text-muted-foreground">
                      <Can perm="users.edit">
                        <button
                          title={writesBlocked ? expiredTitle : 'Edit'}
                          onClick={() => openEdit(u)}
                          disabled={writesBlocked}
                          className="p-1.5 rounded hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                        >
                          {writesBlocked ? (
                            <Lock className="h-4 w-4" />
                          ) : (
                            <Pencil className="h-4 w-4" />
                          )}
                        </button>
                      </Can>
                      <Can perm="users.assign_roles">
                        <button
                          title={writesBlocked ? expiredTitle : 'Assign roles'}
                          onClick={() => openEdit(u, { rolesOnly: !can('users.edit') })}
                          disabled={writesBlocked}
                          className="p-1.5 rounded hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                        >
                          <ShieldCheck className="h-4 w-4" />
                        </button>
                      </Can>
                      {/* Deactivate stays available on an expired plan (it removes
                          access); Activate is paused. Not offered on your own row. */}
                      {me?.id !== u.id && (
                        <Can perm="users.activate">
                          <button
                            title={
                              u.status === 'ACTIVE'
                                ? 'Deactivate'
                                : writesBlocked
                                  ? expiredTitle
                                  : 'Activate'
                            }
                            onClick={() => toggleStatus(u)}
                            disabled={writesBlocked && u.status !== 'ACTIVE'}
                            className="p-1.5 rounded hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                          >
                            <Power
                              className={`h-4 w-4 ${u.status === 'ACTIVE' ? 'text-emerald-500' : ''}`}
                            />
                          </button>
                        </Can>
                      )}
                      <Can perm="users.reset_password">
                        <button
                          title="Reset password"
                          onClick={() => setResetFor(u)}
                          className="p-1.5 rounded hover:bg-muted hover:text-foreground"
                        >
                          <KeyRound className="h-4 w-4" />
                        </button>
                      </Can>
                      {me?.id !== u.id && (
                        <Can perm="users.delete">
                          <button
                            title="Delete"
                            onClick={() => setDeleteFor(u)}
                            className="p-1.5 rounded hover:bg-red-500/10 hover:text-red-500"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </Can>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Create / Edit modal */}
      {showForm && (
        <Overlay onClose={() => setShowForm(false)}>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-foreground">
              {rolesOnly
                ? `Assign Roles — ${editing?.fullName ?? ''}`
                : editing
                  ? 'Edit User'
                  : 'Add New User'}
            </h2>
            <button
              onClick={() => setShowForm(false)}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <form onSubmit={submitForm} className="space-y-3">
            {!rolesOnly && (
              <>
                <div>
                  <label className="text-xs font-medium text-muted-foreground">Full name</label>
                  <input
                    className={inputCls}
                    value={form.fullName}
                    onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground">Email</label>
                  <input
                    type="email"
                    className={inputCls}
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    required
                  />
                </div>
                {!editing && (
                  <div>
                    <label className="text-xs font-medium text-muted-foreground">
                      Temporary password (min 8 chars)
                    </label>
                    <input
                      type="text"
                      className={inputCls}
                      value={form.password}
                      onChange={(e) => setForm({ ...form, password: e.target.value })}
                      placeholder="They change it on first login"
                      required
                    />
                  </div>
                )}
                <div>
                  <label className="text-xs font-medium text-muted-foreground">Status</label>
                  <select
                    className={inputCls}
                    value={form.status}
                    onChange={(e) => setForm({ ...form, status: e.target.value })}
                  >
                    <option value="ACTIVE">Active</option>
                    <option value="INACTIVE">Inactive</option>
                  </select>
                </div>
              </>
            )}
            {/* Roles are only editable with users.assign_roles — otherwise the
                selection would be silently dropped on save. */}
            {can('users.assign_roles') && (
              <div>
                <label className="text-xs font-medium text-muted-foreground">Roles</label>
                <div className="mt-1 grid grid-cols-2 gap-1.5 max-h-40 overflow-y-auto rounded-lg border border-border p-2">
                  {roles.map((r) => (
                    <label
                      key={r.id}
                      className="flex items-center gap-2 text-sm cursor-pointer rounded px-1.5 py-1 hover:bg-muted/40"
                    >
                      <input
                        type="checkbox"
                        checked={form.roleIds.includes(r.id)}
                        onChange={() => toggleRole(r.id)}
                      />
                      {r.name}
                    </label>
                  ))}
                </div>
              </div>
            )}
            {formRestriction && (
              <RestrictionNotice
                kind={formRestriction.kind}
                message={formRestriction.message}
                className="p-4"
              />
            )}
            {formError && <p className="text-xs text-red-500">{formError}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="h-9 px-3 rounded-lg text-sm text-muted-foreground hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="h-9 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 disabled:opacity-60 inline-flex items-center gap-2"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                {rolesOnly ? 'Save roles' : editing ? 'Save changes' : 'Create user'}
              </button>
            </div>
          </form>
        </Overlay>
      )}

      {/* Reset password modal */}
      {resetFor && (
        <Overlay onClose={() => setResetFor(null)}>
          <h2 className="text-base font-semibold text-foreground mb-1">Reset Password</h2>
          <p className="text-xs text-muted-foreground mb-3">
            Set a new temporary password for <strong>{resetFor.fullName}</strong>. They will be
            asked to change it at next login.
          </p>
          <input
            type="text"
            className={inputCls}
            value={resetPassword}
            onChange={(e) => setResetPassword(e.target.value)}
            placeholder="New password (min 8 chars)"
          />
          <div className="flex justify-end gap-2 mt-4">
            <button
              onClick={() => setResetFor(null)}
              className="h-9 px-3 rounded-lg text-sm text-muted-foreground hover:bg-muted"
            >
              Cancel
            </button>
            <button
              onClick={doReset}
              className="h-9 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90"
            >
              Reset
            </button>
          </div>
        </Overlay>
      )}

      {/* Delete confirm */}
      {deleteFor && (
        <Overlay onClose={() => setDeleteFor(null)}>
          <h2 className="text-base font-semibold text-foreground mb-1">Delete User</h2>
          <p className="text-xs text-muted-foreground mb-4">
            Permanently delete <strong>{deleteFor.fullName}</strong> ({deleteFor.email})? This
            cannot be undone.
          </p>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setDeleteFor(null)}
              className="h-9 px-3 rounded-lg text-sm text-muted-foreground hover:bg-muted"
            >
              Cancel
            </button>
            <button
              onClick={doDelete}
              className="h-9 px-4 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-700"
            >
              Delete
            </button>
          </div>
        </Overlay>
      )}
    </div>
  );
}
