# CLAUDE.md — logs data collecter (Enterprise Attendance Platform · Sender)

Concise entry point for AI agents. Detailed rules live in the files linked below — read them when relevant instead of duplicating here.

## What this is
Multi-tenant SaaS **sender**: ingests device punches (Hikvision/Suprema/ZKTeco/Anviz), normalizes them, and delivers **signed webhooks** to HRMS receivers via a transactional outbox. A **separate Laravel receiver** lives at `../attendance system/` (not part of this repo).

## Actual tech stack (authoritative — ignore any doc that says otherwise)
- **Monorepo:** pnpm workspaces + Turborepo (`apps/*`, `packages/*`).
- **API:** NestJS 11 on **Fastify 5** — `apps/api` (TypeScript). **Not Express.**
- **Dashboard:** Next.js 15 (App Router) / React 19 — `apps/dashboard` (TypeScript, Tailwind).
- **Database:** **MySQL 8.4 via `mysql2`** — `packages/database` (raw SQL + custom migration CLI). **Not PostgreSQL.**
- **Messaging/state:** Kafka 3.8 (`packages/kafka`), Redis 7.2 (`packages/redis`).
- **Tests:** **Vitest** (`*.spec.ts`). **Not Jest.**
- **Build/CI:** Turborepo; GitHub Actions `.github/workflows/ci.yml` (lint → typecheck → test → build).

## Canonical docs (don't duplicate — update these)
- Engineering rules: [`AGENTS.md`](AGENTS.md) · Architecture: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · DB: [`docs/DATABASE.md`](docs/DATABASE.md)
- Security/threat: [`docs/SECURITY.md`](docs/SECURITY.md), [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) · Reliability: [`docs/RELIABILITY.md`](docs/RELIABILITY.md)
- Current audit + plan: [`docs/audit/PROJECT_AUDIT.md`](docs/audit/PROJECT_AUDIT.md)
- Agents/skills for this repo: `.claude/agents/`, `.claude/skills/`

## Non-negotiables
1. **Audit before changing.** Read relevant code first; smallest safe change; no unrelated refactors.
2. **Secrets fail CLOSED in production** — never widen a fail-open default; never print/commit secrets; never log tokens/keys. (See audit P0.)
3. **Tenant isolation** — scope every query via `tenantScope`; cross-tenant access must 404, not leak.
4. **Outbox is at-least-once + idempotent** — never claim exactly-once; consumers tolerate duplicates.
5. **Simulated payments only** — no real gateways/credentials.
6. **No destructive ops without explicit approval** — no dropping tables, deleting data, destructive migrations, deploys, publishing images, or changing live env.
7. **Preserve working functionality & conventions.** Backward-compatible migrations only (forward-only SQL + `_schema_migrations`).

## Verify after every change
```
pnpm --filter @attendance/<pkg> typecheck
pnpm --filter @attendance/<pkg> lint
pnpm --filter @attendance/<pkg> test        # Vitest; run focused specs during dev
```
Dashboard runs on `http://*.lvh.me:3001` (non-secure context) — clipboard must use `@/lib/clipboard` `copyText`. API runs under `tsx watch` (auto-reloads). Migrations run via `pnpm migrate:up` (never on startup).

## Report format (every task)
Changed · Why · Files · Tests run + results · Security implications · Remaining risks · Next steps. Never mark unverified work as done.
