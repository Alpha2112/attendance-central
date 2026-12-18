'use client';

/**
 * Public site chrome: the `.mk` themed scroll container, brand mark, header with
 * a mobile menu, footer, and the scroll-reveal hook. Used by the homepage, the
 * sign-in page and the registration wizard so they read as one product.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Menu, Moon, Sun, X } from 'lucide-react';
import { useTheme } from '@/components/theme-provider';
import { classifyHost, rootDomainOf } from '@/lib/host';

export const PRODUCT_NAME = 'Techive Attendance';

/** Brand mark: a fingerprint-arc glyph inside a rounded evergreen tile. */
export function BrandMark({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-center justify-center rounded-[10px] bg-primary text-primary-foreground shadow-sm ${className}`}
      aria-hidden
    >
      <svg viewBox="0 0 24 24" className="h-[60%] w-[60%]" fill="none" stroke="currentColor">
        <path strokeWidth="1.8" strokeLinecap="round" d="M6.5 15.5a6 6 0 0 1 11 0" />
        <path strokeWidth="1.8" strokeLinecap="round" d="M4 12.5a8.5 8.5 0 0 1 16 0" />
        <path strokeWidth="1.8" strokeLinecap="round" d="M9 18.5a3.2 3.2 0 0 1 6 0" />
        <circle cx="12" cy="20" r="1.1" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}

export function Brand({ href }: { href?: string }) {
  const inner = (
    <>
      <BrandMark />
      <span className="text-[15px] font-semibold tracking-tight text-foreground">
        {PRODUCT_NAME}
      </span>
    </>
  );
  return href ? (
    <Link
      href={href}
      className="flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {inner}
    </Link>
  ) : (
    <span className="flex items-center gap-2.5">{inner}</span>
  );
}

/**
 * The public homepage URL. On the landing host it is "/"; elsewhere (auth host,
 * legacy localhost) it is the root domain, so nav links land on the homepage.
 */
export function useHomeHref(): string {
  const [href, setHref] = useState('/');
  useEffect(() => {
    const { host, protocol, port } = window.location;
    const kind = classifyHost(host).kind;
    if (kind === 'landing' || kind === 'legacy') return setHref('/');
    setHref(`${protocol}//${rootDomainOf(host)}${port ? `:${port}` : ''}/`);
  }, []);
  return href;
}

/** Themed, independently scrolling page (the app body itself does not scroll). */
export function PublicShell({
  children,
  scrollRef,
}: {
  children: React.ReactNode;
  scrollRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={scrollRef}
      id="mk-scroll"
      className="mk relative h-screen w-full overflow-y-auto overflow-x-hidden bg-background text-foreground antialiased"
    >
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
      >
        Skip to content
      </a>
      {children}
    </div>
  );
}

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === 'dark';
  return (
    <button
      type="button"
      onClick={() => setTheme(dark ? 'light' : 'dark')}
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
      className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}

export const NAV = [
  { id: 'product', label: 'Product' },
  { id: 'how', label: 'How it works' },
  { id: 'features', label: 'Features' },
  { id: 'security', label: 'Security' },
] as const;

/** Smoothly scrolls the public scroll container to a section (honours reduced motion). */
export function scrollToSection(id: string): boolean {
  const el = document.getElementById(id);
  if (!el) return false;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  history.replaceState(null, '', `#${id}`);
  return true;
}

export function SiteHeader({
  variant = 'home',
  activeId,
  hideRegister = false,
}: {
  /** Hide the "Register your organization" button (on the register page itself). */
  hideRegister?: boolean;
  /** `home` shows the section nav; `minimal` (auth pages) only brand + actions. */
  variant?: 'home' | 'minimal';
  activeId?: string | null;
}) {
  const homeHref = useHomeHref();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const scroller = document.getElementById('mk-scroll');
    if (!scroller) return;
    const onScroll = () => setScrolled(scroller.scrollTop > 8);
    onScroll();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, []);

  // Close the mobile menu on Escape and keep focus inside it while open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', onKey);
    menuRef.current?.querySelector<HTMLElement>('a,button')?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const onNav = useCallback(
    (e: React.MouseEvent, id: string) => {
      setOpen(false);
      if (variant === 'home' && scrollToSection(id)) e.preventDefault();
    },
    [variant],
  );

  const sectionHref = (id: string) => (variant === 'home' ? `#${id}` : `${homeHref}#${id}`);

  return (
    <header
      className={`sticky top-0 z-50 transition-[background-color,box-shadow,border-color] duration-300 ${
        scrolled || open
          ? 'border-b border-border/70 bg-background/85 shadow-[0_1px_0_0_hsl(var(--border)/0.4)] backdrop-blur-xl'
          : 'border-b border-transparent bg-transparent'
      }`}
    >
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-6">
        <Brand href={homeHref} />

        {variant === 'home' && (
          <nav aria-label="Primary" className="hidden items-center gap-1 lg:flex">
            {NAV.map((n) => (
              <a
                key={n.id}
                href={sectionHref(n.id)}
                onClick={(e) => onNav(e, n.id)}
                aria-current={activeId === n.id ? 'true' : undefined}
                className={`whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  activeId === n.id
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {n.label}
              </a>
            ))}
          </nav>
        )}

        <div className="flex items-center gap-1.5">
          <ThemeToggle />
          <Link
            href="/login"
            className="hidden whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:inline-flex"
          >
            Sign in
          </Link>
          {!hideRegister && (
            <Link
              href="/register"
              className="group hidden whitespace-nowrap items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:shadow-md hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:inline-flex"
            >
              Register your organization
              <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
            </Link>
          )}
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls="mk-mobile-menu"
            aria-label={open ? 'Close menu' : 'Open menu'}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
          >
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {open && (
        <div
          id="mk-mobile-menu"
          ref={menuRef}
          className="border-t border-border/70 bg-background/95 px-5 pb-6 pt-2 backdrop-blur-xl animate-in fade-in slide-in-from-top-2 duration-200 lg:hidden"
        >
          <nav aria-label="Mobile" className="flex flex-col">
            {NAV.map((n) => (
              <a
                key={n.id}
                href={sectionHref(n.id)}
                onClick={(e) => onNav(e, n.id)}
                className="flex h-12 items-center border-b border-border/50 text-base font-medium text-foreground"
              >
                {n.label}
              </a>
            ))}
          </nav>
          <div className="mt-5 grid gap-2.5">
            <Link
              href="/register"
              onClick={() => setOpen(false)}
              className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary text-sm font-semibold text-primary-foreground"
            >
              Register your organization <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/login"
              onClick={() => setOpen(false)}
              className="flex h-12 items-center justify-center rounded-xl border border-border bg-card text-sm font-semibold text-foreground"
            >
              Sign in
            </Link>
          </div>
        </div>
      )}
    </header>
  );
}

export function SiteFooter() {
  const homeHref = useHomeHref();
  return (
    <footer className="border-t border-border/70">
      <div className="mx-auto grid max-w-6xl gap-10 px-5 py-12 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr]">
        <div className="max-w-xs space-y-3">
          <Brand href={homeHref} />
          <p className="text-sm leading-relaxed text-muted-foreground">
            Collects punches from your biometric terminals and delivers them, signed, to your HR and
            payroll systems.
          </p>
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-foreground">Product</p>
          <ul className="mt-3 space-y-2 text-sm">
            {NAV.map((n) => (
              <li key={n.id}>
                <a
                  href={`${homeHref}#${n.id}`}
                  className="text-muted-foreground transition-colors hover:text-foreground"
                >
                  {n.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-foreground">Account</p>
          <ul className="mt-3 space-y-2 text-sm">
            <li>
              <Link
                href="/register"
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                Register your organization
              </Link>
            </li>
            <li>
              <Link
                href="/login"
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                Sign in
              </Link>
            </li>
            <li>
              <Link
                href="/forgot-password"
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                Reset password
              </Link>
            </li>
          </ul>
        </div>
      </div>
      <div className="border-t border-border/60">
        <p className="mx-auto max-w-6xl px-5 py-5 text-xs text-muted-foreground sm:px-6">
          © {new Date().getFullYear()} {PRODUCT_NAME}
        </p>
      </div>
    </footer>
  );
}

/**
 * Marks `.mk-reveal` descendants `data-visible` (an attribute React never resets) as they scroll into view inside
 * the public scroll container. Everything is visible immediately when
 * IntersectionObserver is missing or the user prefers reduced motion.
 */
export function useReveal(rootRef: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const items = Array.from(root.querySelectorAll<HTMLElement>('.mk-reveal'));
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || typeof IntersectionObserver === 'undefined') {
      items.forEach((el) => el.setAttribute('data-visible', ''));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.setAttribute('data-visible', '');
            io.unobserve(e.target);
          }
        }
      },
      { root, rootMargin: '0px 0px -8% 0px', threshold: 0.12 },
    );
    items.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [rootRef]);
}

/** Tracks which homepage section is in view (for the nav highlight). */
export function useActiveSection(
  ids: readonly string[],
  rootRef: React.RefObject<HTMLElement | null>,
) {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { root, rootMargin: '-35% 0px -55% 0px', threshold: [0, 0.25, 0.5] },
    );
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    });
    return () => io.disconnect();
  }, [ids, rootRef]);
  return active;
}
