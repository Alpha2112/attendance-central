'use client';

import React from 'react';
import Link from 'next/link';
import { Layers, ArrowRight, ShieldCheck, Boxes, Activity } from 'lucide-react';

/**
 * Public landing page (Tenant Workspaces Phase B). Shown at the platform apex /
 * www host. Tenant workspaces live at their own `{tenant}.<root>` subdomains.
 */
export default function LandingPage() {
  return (
    <div className="min-h-screen w-full bg-background text-foreground">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
            <Layers className="h-5 w-5" />
          </div>
          <span className="text-sm font-semibold tracking-tight">Techive Attendance</span>
        </div>
        <nav className="flex items-center gap-2">
          <Link
            href="/login"
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Sign in
          </Link>
          <Link
            href="/register"
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
          >
            Get started <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-6">
        <section className="py-20 text-center md:py-28">
          <div className="mx-auto mb-5 inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
            </span>
            Multi-tenant attendance platform
          </div>
          <h1 className="mx-auto max-w-3xl text-balance text-4xl font-bold tracking-tight md:text-5xl">
            Biometric attendance collection for every organization
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-pretty text-base text-muted-foreground md:text-lg">
            Collect punches from your devices, map employees, and stream events to your systems —
            each organization in its own secure workspace.
          </p>
          <div className="mt-8 flex items-center justify-center gap-3">
            <Link
              href="/register"
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
            >
              Create a workspace <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/login"
              className="rounded-lg border border-border px-5 py-2.5 text-sm font-semibold text-foreground transition-colors hover:bg-muted/50"
            >
              Sign in
            </Link>
          </div>
        </section>

        <section className="grid grid-cols-1 gap-4 pb-24 md:grid-cols-3">
          {[
            {
              icon: Boxes,
              title: 'Isolated workspaces',
              body: 'Every organization gets its own workspace and data boundary.',
            },
            {
              icon: Activity,
              title: 'Live punch collection',
              body: 'Pull from terminals, monitor delivery, and recover missed events.',
            },
            {
              icon: ShieldCheck,
              title: 'Secure by design',
              body: 'Role-based access, audit trails, and per-tenant isolation.',
            },
          ].map((f) => (
            <div key={f.title} className="rounded-xl border border-border bg-card p-5 shadow-xs">
              <div className="mb-3 inline-flex h-9 w-9 items-center justify-center rounded-lg bg-muted text-foreground">
                <f.icon className="h-5 w-5" />
              </div>
              <h3 className="text-sm font-semibold">{f.title}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{f.body}</p>
            </div>
          ))}
        </section>
      </main>

      <footer className="border-t border-border/60 py-6 text-center text-xs text-muted-foreground">
        © {new Date().getFullYear()} Techive Attendance Platform
      </footer>
    </div>
  );
}
