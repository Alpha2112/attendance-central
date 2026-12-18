# Design System (Phase 6)

Documents the dashboard's existing design system so it can be reused consistently. **Canonical sources:** `apps/dashboard/src/app/globals.css` (tokens) and `apps/dashboard/tailwind.config.ts` (scale, breakpoints, radius mapping). This file describes them; it does not redefine them.

## 1. Approach
shadcn/ui-style: **semantic HSL CSS variables** on `:root`, re-declared for dark mode, consumed through Tailwind (`bg-background`, `text-foreground`, `border-border`, …). Theme is user-selectable **Light / Dark / System Default** (menu in the header); `body` sets `bg-background text-foreground` (`layout.tsx:36`).

## 2. Color tokens (HSL, from `globals.css`)
| Token | Light | Dark |
|---|---|---|
| `--background` | `0 0% 100%` | `240 10% 3.9%` |
| `--foreground` | `240 10% 3.9%` | `0 0% 98%` |
| `--card` / `--popover` | `0 0% 100%` | `240 10% 5.5%` |
| `--primary` | `240 5.9% 10%` | `0 0% 98%` |
| `--muted` / `--accent` | `240 4.8% 95.9%` | `240 3.7% 15.9%` |
| `--border` | `240 5.9% 90%` | `240 3.7% 15.9%` |
| `--ring` (focus) | `240 5.9% 10%` | `240 4.9% 83.9%` |

Always use the token (`bg-card`, `text-muted-foreground`, `border-border`), never a raw hex, so light/dark both work.

## 3. Status palette (observed, Badge-driven)
Status is always **color + text label** (never color-alone), which is the right accessibility choice. Observed conventions:
- **Emerald/green** — healthy / ACTIVE / ONLINE / Delivered / success (e.g. "100% success", "CLUSTER: OK").
- **Rose/red** — destructive / failed / missing (e.g. "Clear All Logs", Failed). Addressed via the semantic `danger-*` scale — see §8.
- **Amber/yellow** — warning / vendor highlight / retrying.
- **Indigo/purple** — auth & signing (e.g. `ED25519` badge).
- **Blue** — informational / Automatic sync.
- **Muted/gray** — neutral / disabled / pending.

Keep these semantic (don't reuse a status hue for a decorative accent). When adding a chart or KPI, follow the `dataviz` skill and reuse these as the status ramp.

## 4. Typography, spacing, shape
- **Font:** `font-sans` (system/Inter stack) via `layout.tsx`.
- **Radius:** `--radius: 0.75rem`; Tailwind maps `rounded-lg/md/sm` off it (`tailwind.config.ts`).
- **Layout:** full-height app shell (`h-screen overflow-hidden`), fixed sidebar + header, content scrolls internally.
- **Breakpoints:** Tailwind `screens` are defined in config — **but the shell doesn't use them for the sidebar** (see UX-2 in `UX_REVIEW.md`); adopt them for a responsive layout.

## 5. Components (reuse these; don't re-invent)
- `components/stat-tile.tsx` — KPI tile (title, value, delta, hint, icon).
- `components/ui/card.tsx`, `badge.tsx`, `button.tsx`, `input.tsx`, `table.tsx` — shadcn primitives.
- `components/app-shell.tsx`, `sidebar.tsx`, `workspace-switcher.tsx` — chrome.
- `components/integration-edit-drawer.tsx`, `device-multi-select.tsx` — feature-level shared pieces (slide-over drawer pattern + chip multiselect).
- `lib/clipboard.ts` `copyText` — **required** for any copy button (the app runs on non-secure `*.lvh.me`, where `navigator.clipboard` is undefined).

## 6. Patterns
- **KPI row** of `StatTile`s above a data table (dashboard, integrations, recovery).
- **Data table** with status badges + row kebab actions + keyset pagination + a filter bar (pills + search) above it.
- **Right-side slide-over drawer** for create/edit/confirm (integrations, recovery) — scrim + Escape-to-close.
- **Destructive actions** use the `danger-*` accent + icon and a confirmation drawer (see §8).

## 7. Recommendations (from the review)
1. Add `aria-label`s to icon-only buttons (UX-1).
2. Introduce a responsive breakpoint for the sidebar (UX-2).
3. Prefer in-layout skeletons over full-page loaders (UX-3).
4. Run the tokens through a WCAG-AA contrast check and codify a focus-ring style everywhere (`--ring` exists — ensure it's applied on all interactive elements). **(Done — UX-5/UX-5b.)**
5. This file + `UX_REVIEW.md` are the design-system record; keep them next to `globals.css`/`tailwind.config.ts` as the single source of truth.
6. Consolidate the raw `rose-*` palette usages behind a semantic token. **(Done — see §8.)**

## 8. Danger / destructive color tokens (consolidation)

Previously ~32 dashboard files referenced Tailwind's raw `rose-*` palette directly for the "danger / error / critical / destructive" role, so the brand danger hue had no single source of truth. These are now routed through a **semantic `danger` scale** declared once in `tailwind.config.ts`:

```ts
import colors from 'tailwindcss/colors';
// ...
danger: colors.rose, // danger-50 … danger-950
```

- Every former `*-rose-NNN` utility is now `*-danger-NNN` (`text-danger-600 dark:text-danger-400`, `bg-danger-500/10`, `border-danger-500/30`, etc.). This is a **pure alias — zero visual change today** — but the brand danger hue can now be re-pointed in one line, and no page hardcodes a raw Tailwind color.
- **Two distinct roles, deliberately kept separate:**
  - **`danger-*`** — danger/error **text, badges, banners, status dots, required-field markers**. Keeps the WCAG-AA-passing `danger-600 / dark:danger-400` text pattern established in UX-5b.
  - **`destructive` token** (`--destructive` in `globals.css`) — reserved for **solid destructive buttons** (`bg-destructive` + `text-destructive-foreground`), which is WCAG-tuned for white-on-fill in both modes. It is intentionally **not** used for danger *text on dark surfaces* (its dark value `0 62.8% 30.6%` would fail text contrast — that is exactly why the text role uses `danger-400` in dark mode).
- To re-brand the danger hue: change the one `danger:` line in `tailwind.config.ts` (and `--destructive` in `globals.css` if the solid-button fill should match).
