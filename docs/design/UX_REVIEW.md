# UX & Accessibility Review (Phase 6)

Dashboard: Next.js 15 / React 19 / Tailwind. Audited live on `http://admin.lvh.me:3001` (Platform Super Admin) with Claude in Chrome + confirmed against the component code. Screenshots were captured for the dashboard, Punch Logs, Integrations, the loading state, and light/dark themes.

## 1. Strengths (verified)
- **Information architecture / navigation (PASS).** Sidebar is grouped and clearly labeled: *Core Platform · Device Fleet · Outbound & Telemetry · Platform Administration*. Active state is obvious; a collapse control exists.
- **Dashboard (PASS).** Scannable: plan/usage/alerts cards + KPI stat tiles (devices, attendance, identity, webhook success, roles) + an **Infrastructure Telemetry** panel showing MySQL/Redis/Kafka with `ONLINE` status + latency. Status is text + color (not color-alone).
- **Log table — Punch Logs (PASS for a log console).** Hits the log-management priorities: **vendor / verification / source / sync status badges**, **dual timestamps** (human local + raw UTC), **keyset pagination** ("3 of 3 loaded"), useful **filters** (Vendor / Type / Sync pills + search), and the destructive **Clear All Logs** is correctly styled (red + trash icon). Partition badge (`p202612`) surfaces the backing table.
- **Integrations (PASS).** Outbox KPI tiles (backlog, deliveries, success rate, avg latency) + signed-webhook table (Auth & Signing `ED25519` badge, `ACTIVE` status) + guided "Register integration".
- **Theming (PASS).** Theme menu offers **Light / Dark / System Default** (respecting the OS preference is an accessibility win). Dark mode is **consistent across the whole shell** (sidebar, header, cards, tables, badges all re-themed, badges stay legible).

## 2. Findings & recommendations
| ID | Finding | Evidence | Priority | Recommendation |
|---|---|---|---|---|
| **UX-1** | ~~Icon-only header buttons have no accessible name~~ **FIXED (2026-12-09)** | The notifications bell and account-menu buttons in `header.tsx` lacked a name (theme toggle already had an `sr-only` label). Added `aria-label="Notifications"` + `aria-label="Account menu"`. Verified live: the a11y tree now reports `button "Notifications"`, `button "Account menu"`, `button "Toggle theme"`. | **DONE** | — |
| **UX-2** | ~~No responsive/mobile layout~~ **FIXED (2026-12-09)** | Below `md` the sidebar is now an **off-canvas drawer**: a hamburger button (`header.tsx`, `md:hidden`) opens it; it slides in over a scrim (`sidebar.tsx`), closes on scrim-click, Escape, or navigation, and locks body scroll while open. On `md+` the sidebar is unchanged (in-flow, collapsible). Dashboard typecheck + lint clean; desktop verified unchanged in Chrome. | **DONE** | **Mobile reflow not screenshot-verified here** — the Chrome extension renders at a fixed ~1536px viewport, so media queries don't trigger. Verify in **DevTools device mode** (F12 → device toolbar → a phone preset). |
| **UX-3** | **Loading state replaces the whole shell** (sidebar + header disappear, centered "Loading…"). | Integrations route screenshot during load. | P3 | Prefer an in-layout skeleton (keep nav/header, skeleton the content) so navigation stays available and layout doesn't jump. |
| **UX-4** | ~~Nav links' accessible names unverified~~ **RESOLVED — not an issue.** Re-check showed the sidebar links expose their text names ("Dashboard", "Punch Logs", …); the earlier empty-name reading was a tree-snapshot artifact. | Live `find` after reload. | DONE | — |
| **UX-5** | **Contrast measured & fixed (2026-12-09).** Ran every key token pair through a WCAG calculator. **Dark mode: all PASS.** Light mode had 3 fails → 2 fixed, 1 accepted. | Computed ratios (sRGB relative luminance). | **DONE (+1 follow-up)** | See below. |

### UX-5 contrast results (measured)
Light-mode fails and resolution (in `apps/dashboard/src/app/globals.css`):
- `muted-foreground` on muted/secondary surfaces: **4.39:1 → FAIL**. Fixed: `--muted-foreground` `46.1% → 44%` lightness → **4.74:1 on muted, 5.21:1 on white (PASS)**.
- white text on the destructive button: **3.60:1 → FAIL**. Fixed: `--destructive` `60.2% → 46%` lightness (same hue+saturation, still vivid red) → **5.00:1 (PASS)**.
- `--border` on background: **1.27:1** (below the 3:1 non-text target). **Accepted, not changed** — these are decorative separators (WCAG 1.4.11 exempts purely decorative boundaries), and interactive focus is carried by the high-contrast `--ring` (near-black) focus state. Forcing 3:1 borders would heavily box the entire UI (a redesign, not a fix).

### UX-5b — direct `rose-*` utility contrast (DONE 2026-12-09)
The `--destructive` token governs only ~5 files; ~32 use `rose-*` utilities directly. Rather than a blanket 32-file refactor (most are safe `bg-rose-500/10` **tints** with `text-rose-600`, which pass), I measured the Tailwind rose shades against white text and fixed only the genuine failures:
- Shade reference (white text): `rose-400` 2.69:1 ✗ · `rose-500` **3.67:1 ✗** · `rose-600` 4.70:1 ✓ · `rose-700` 6.29:1 ✓.
- **Fixed (4 spots):** the three dropdown "Delete" items using `text-rose-400` on the white popover (~2.7:1 — the worst offenders: `devices/page.tsx:943`, `mappings/page.tsx:1151`, `punches/page.tsx:676`) → `text-rose-600 dark:text-rose-400` (+ matching focus states), and the one solid destructive button whose **hover** dropped to `bg-rose-500` (`devices/page.tsx:1357`) → `hover:bg-rose-700`. Typecheck + lint clean.
- **Left as-is (acceptable):** `text-rose-500` on **icon-only** delete buttons (icons use the 3:1 non-text threshold — 3.67 passes) and rose-500 status dots / meter fills (non-text graphics ≥3:1). *Optional later:* consolidate destructive styling onto `--destructive`/`bg-destructive`, and bump any `text-rose-500` **text labels** (3.67:1) to `rose-600` — a brand-accent cleanup, not an AA blocker.
| **UX-6** | **Empty & error states not exercised** this pass (data was present). | — | P3 | Verify every list/table has a designed empty state and a clear error state (retry affordance), especially on fetch failure. |

## 3. Method & limitation
Verified visually in Chrome (light + dark, 3 core pages + loading state) and cross-checked against components. **Not done:** true mobile-width reflow (the extension renders at a fixed size; resize didn't reflow — UX-2 is evidenced from code instead), full keyboard-only walkthrough, and automated contrast measurement. Those remain for a dedicated accessibility pass (axe/Lighthouse) and a real device/DevTools device-mode check.
