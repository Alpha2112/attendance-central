# Project Audit — `logs data collecter` (Enterprise Attendance Platform, Sender)

**Audience:** engineering leadership + the team maintaining this repo.
**Date:** 2026-12-09 · **Scope:** Phase 0 discovery only (read-only; no application code changed).
**Method:** direct inspection of the repository (package manifests, source, migrations, Docker, CI, env). Findings cite concrete files. Secret *values* are not reproduced; only insecure *default placeholders* already present in source are quoted as evidence.

> **Important correction to the engagement brief.** The brief assumed **Express.js + PostgreSQL + plain JavaScript**. The repository evidence contradicts all three. The actual stack is a **TypeScript monorepo**: **NestJS 11 on Fastify 5** (API), **Next.js 15 / React 19** (dashboard), **MySQL 8.4 via `mysql2`** (no PostgreSQL anywhere), with Kafka, Redis, device adapters, Docker, and k8s manifests. There is also a **separate Laravel receiver** project (`../attendance system/`) that this platform delivers webhooks to — out of scope for this audit except where the contract matters.

---

## 1. Executive summary

This is a **mature, substantially-built** enterprise platform, not a greenfield or demo. It is a multi-tenant SaaS "sender" that ingests attendance punches from physical devices (Hikvision, Suprema, ZKTeco, Anviz), normalizes them, and delivers them to downstream HRMS receivers via a signed transactional-outbox webhook pipeline. It already has JWT auth + RBAC, multi-tenant isolation, a 28-migration MySQL schema, 52 test files, a CI pipeline, Dockerfiles, k8s manifests, monitoring, and an extensive `docs/` tree.

**Overall production-readiness: PARTIAL.** The architecture and feature set are strong. The blocking gaps are a small number of **insecure secret defaults that fail *open* instead of *closed*** (P0), an **out-of-date `.env.example`** that omits those very secrets, and some **breadth gaps** (rate limiting, systematic input validation, dependency-vulnerability scanning in CI). None require a rewrite; all are targeted hardening.

**Top priorities:** (1) make the three insecure default secrets fail closed in production; (2) complete `.env.example`; (3) add dependency scanning to CI; (4) broaden rate limiting and formalize input validation.

---

## 2. Existing architecture

**Monorepo** (pnpm workspaces + Turborepo). `pnpm-workspace.yaml` → `apps/*`, `packages/*`.

```
apps/
  api/          NestJS 11 on Fastify 5 — REST API, 30 feature modules, 144 TS files
  dashboard/    Next.js 15 (App Router) / React 19 — 39 pages, Tailwind, shadcn-style
packages/
  database/     MySQL (mysql2) — 28 SQL migrations + custom CLI runner + seeds
  integration/  WebhookSigner (Ed25519/HMAC), outbox dispatcher, normalizer
  contracts/    shared event/DTO contracts
  config/       zod-validated env schemas (api/db/kafka/redis)
  kafka/ redis/ logging/ observability/ security/   cross-cutting infra
  collector/    device-sync CLI
  adapter-hikvision / -suprema / -zkteco / -anviz    vendor device connectors
  simulator/ qa-engine/   load + chaos tooling
```

**Data flow (sender):** device → adapter/collector → `attendance_logs` (+ `raw_punch_logs`) → transactional **`outbox_events`** → outbox dispatcher signs (Ed25519 or HMAC) + POSTs to each tenant's registered `integrations` endpoint → records a row in **`delivery_attempts`**. A **Punch Log Recovery** module (`/recovery`) lets operators monitor and manually resend. Kafka is present as the event backbone; Redis for ephemeral/distributed state.

**Multi-tenancy:** JWT + RBAC with `jwt-auth.guard`, `permissions.guard`, `workspace-context.guard`; per-tenant subdomain workspaces; tenant-scoped SQL (`tenantScope`). The receiver is database-per-tenant (separate project).

---

## 3. Technology inventory (evidence-based)

| Layer | Actual technology | Evidence |
|---|---|---|
| Runtime | Node.js ≥20 (CI uses 22) | `package.json` engines; `.github/workflows/ci.yml` |
| Language | **TypeScript 5.7** (strict) | root `tsconfig.base.json`, all `src/**/*.ts` |
| API framework | **NestJS 11 + Fastify 5** (not Express) | `apps/api/package.json` (`@nestjs/platform-fastify`, `fastify`) |
| Frontend | **Next.js 15.1.7 / React 19** (not Vue) | `apps/dashboard/package.json` |
| Database | **MySQL 8.4 via `mysql2`** (not PostgreSQL) | `packages/database` dep `mysql2`; `docker-compose.yml` `mysql:8.4`; no `pg`/`postgres` refs |
| Messaging | Apache Kafka 3.8 | `docker-compose.yml`; `packages/kafka` |
| Cache/state | Redis 7.2 | `docker-compose.yml`; `packages/redis` |
| Auth | Custom HS256 JWT + RBAC | `apps/api/src/modules/auth/jwt.util.ts` |
| Build/orchestration | Turborepo 2.4, pnpm 9.15 | `turbo.json`, `pnpm-lock.yaml` |
| Tests | **Vitest 3** (52 spec files) | `*/vitest`, `*.spec.ts` |
| Containers | Docker (per-app Dockerfiles) + k8s manifests | `apps/*/Dockerfile`, `deploy/docker/*`, `deploy/k8s/*` |
| Observability | Prometheus/Grafana + alert rules | `docker-compose.monitoring.yml`, `deploy/monitoring/` |
| CI | GitHub Actions (lint, typecheck, test, build) | `.github/workflows/ci.yml` |

---

## 4. Application components (API modules)

30 API feature modules: `auth, roles, users, tenant-management, workspaces, subdomain, platform, registration, activation-codes, tokens, devices, registry, mappings, punches, recovery, integrations, plans, entitlements, payments, settings, dashboard, audit, health, mailer, kafka, redis, database, config, logging, common`.

Dashboard: 39 App-Router pages (login, punches, live, integrations + guided setup + details, recovery, mappings, tenants, plans/billing, platform admin, settings, etc.).

---

## 5. Security findings

| ID | Finding | Priority |
|---|---|---|
| **SEC-1** | Insecure **default JWT secret** fails open in production | **P0** |
| **SEC-2** | Insecure **default webhook signing master key** fails open | **P0** |
| **SEC-3** | Insecure **default DB password** | **P1** |
| **SEC-4** | `.env.example` **omits all secret keys** (`JWT_SECRET`, `WEBHOOK_SIGNING_MASTER_KEY`) | **P1** |
| **SEC-5** | **CORS defaults to `*`** | **P2** |
| **SEC-6** | **No dependency-vulnerability scanning** in CI | **P2** |
| **SEC-7** | **Rate limiting** applied narrowly (registration only) | **P2** |
| **SEC-8** | **Input validation is manual/ad-hoc** (no global ValidationPipe) | **P2** |

**SEC-1 — Default JWT secret (P0).**
- *Evidence:* `packages/config/src/schemas/api.schema.ts:16` — `JWT_SECRET: z.string().default('dev-insecure-change-me-attendance-jwt-secret')`. The `.default()` means a missing env var does **not** fail startup; the app runs with a publicly-known secret.
- *Risk:* Anyone who knows this repo's default can forge valid JWTs for any user/role/tenant → complete authentication & authorization bypass, cross-tenant access.
- *Fix:* In `production`, require `JWT_SECRET` (no default) **and** reject the known placeholder — fail closed at boot. Keep the dev default only for `NODE_ENV!=production`.
- *Verify:* boot with `NODE_ENV=production` and no `JWT_SECRET` → process must exit non-zero with a clear error; unit test on the schema.

**SEC-2 — Default webhook signing master key (P0).**
- *Evidence:* `packages/integration/src/webhook/webhook-signer.ts:18,41` — `DEFAULT_MASTER_KEY = 'techive-dev-webhook-master-key-change-me'`; `this.masterKey = masterKey || process.env['WEBHOOK_SIGNING_MASTER_KEY'] || DEFAULT_MASTER_KEY`.
- *Risk:* If `WEBHOOK_SIGNING_MASTER_KEY` is unset in production, every per-integration signing key is derived from a public master key → an attacker can forge valid webhook signatures to receivers (spoofed attendance data), defeating the whole signing design.
- *Fix:* Same fail-closed pattern in production; add to `.env.example` and deployment docs.
- *Verify:* production boot without the var → refuse to start (or refuse to sign); signer unit test.

**SEC-3 — Default DB password (P1).** `packages/config/src/schemas/database.schema.ts:7` — `DB_PASSWORD: ... .default('attendance_pass')`. Known default credential; acceptable for local Docker, dangerous if it reaches a real environment. *Fix:* require in production, document in `.env.example`.

**SEC-4 — `.env.example` omits secrets (P1).** `grep` of `.env.example` returns **no** `JWT_SECRET`, `WEBHOOK_SIGNING_MASTER_KEY`, or any `*SECRET*` key, yet both are used by code. Operators copying `.env.example` get a silently-insecure deployment (compounds SEC-1/2). *Fix:* add every required secret as a **commented placeholder** (never a real value), grouped and documented.

**SEC-5 — CORS `*` default (P2).** `api.schema.ts:12` `CORS_ORIGIN` defaults to `'*'`. JWT-in-header mitigates classic cookie CSRF, but `*` is still overly permissive for an authenticated API. *Fix:* require an explicit allow-list in production.

**SEC-6 — No dependency scanning (P2).** `ci.yml` runs lint/typecheck/test/build but no `pnpm audit` / `osv-scanner` / Dependabot. *Fix:* add a non-blocking (then blocking) advisory scan job + Dependabot.

**SEC-7 — Rate limiting breadth (P2).** A `rate-limit.guard.ts` exists but is wired in the **registration** module only (`apps/api/src/modules/registration/`). Auth/login and ingestion endpoints appear unthrottled. *Fix:* apply throttling to auth + any public ingestion routes.

**SEC-8 — Validation not global (P2).** `main.ts` registers a global exception filter + logging interceptor but **no `ValidationPipe`**; no `class-validator` decorators found; 14 DTO files are plain types; ~30 files validate manually (zod/`BadRequestException`). Validation works but is inconsistent and easy to miss on new endpoints. *Fix:* standardize (global zod/validation pipe or class-validator) so untrusted input is validated by construction.

**Good, already in place:** `@fastify/helmet` (CSP enabled in production — `main.ts:35`), bounded 25 MB body limit (`main.ts:19`), graceful shutdown (`enableShutdownHooks`, `main.ts:31`), global exception filter that avoids leaking internals (`main.ts:47`), `.env` correctly git-ignored with `!.env.example` kept, RBAC guards, tenant-scoped queries, Suprema SDK material excluded from VCS.

---

## 6. Reliability findings

- **Transactional outbox** is implemented (`outbox_events` + `delivery_attempts`), which is the right pattern for at-least-once delivery and idempotency (dedupe via `event_id`/`event_fingerprint`). **Do not claim exactly-once.** — *good.*
- **Graceful shutdown** present. — *good.*
- **REL-1 (P2):** 25 MB body limit is generous for a punch API; consider a smaller limit on ingestion routes to bound memory under abuse.
- **REL-2 (P2):** Confirm bounded queues/backpressure on the outbox dispatcher and connection-pool sizing under high ingest (pool limit via `DB_CONNECTION_LIMIT`). Needs a focused pass + load test (`packages/simulator`, `qa-engine` already exist — `docs/CHAOS_TEST_REPORT.md` suggests prior chaos testing).
- **REL-3 (P3):** Verify dead-letter handling for permanently-failing deliveries vs. infinite retry.

---

## 7. Performance findings (not yet measured)

No profiling performed in Phase 0 (the brief says measure before optimizing). Candidates to measure: high-volume ingest throughput, outbox dispatch latency, delivery-history queries on large `delivery_attempts`, and pagination strategy on log tables. `packages/simulator` + `qa-engine` provide the harness. **No new infrastructure (Redis/Kafka/K8s) is needed — those already exist.**

---

## 8. Database findings

- **DB-1 (P2):** 28 forward-only SQL migrations with a custom runner tracked in `_schema_migrations`; **no down/rollback migrations**. Document the rollback/restore story (there is a `docs/BACKUP_RESTORE.md` — verify it covers schema rollback).
- **DB-2 (P2):** Confirm indexing on hot paths — `delivery_attempts(outbox_event_id)`, `(integration_id, created_at)` exist (migration 001); verify large-table (`attendance_logs`) pagination is keyset/cursor per `AGENTS.md` rule, not large OFFSET.
- **DB-3 (P3):** Data retention/partitioning for `attendance_logs` / `delivery_attempts` (monthly partitioning is an `AGENTS.md` intent — verify implemented).
- *Good:* FK `ON DELETE CASCADE` from `delivery_attempts`→`integrations`; connection pooling via `mysql2` pool.

---

## 9. Docker & infrastructure findings

- *Good:* per-app Dockerfiles (`apps/api`, `apps/dashboard`) + `deploy/docker/*`, k8s manifests (`deploy/k8s/`), monitoring stack, healthcheck module (`modules/health`).
- **INF-1 (P2):** Audit Dockerfiles for multi-stage builds, non-root `USER`, and minimal runtime base (not inspected line-by-line in Phase 0).
- **INF-2 (P2):** CI has no Docker-build verification or image scanning step.
- **INF-3 (P3):** Confirm k8s manifests set resource limits, liveness/readiness probes, and DB-readiness ordering.

---

## 10. Frontend & UX findings

A real, sizable Next.js dashboard (39 pages) using Tailwind + a shadcn-style component set, with light/dark theming. **It does require review, not a redesign.** Observed in this session's work: good drawer/wizard patterns and status indicators; a recently-fixed **clipboard copy** bug (non-secure-context hosts) now routed through `@/lib/clipboard`. Formal **UX / accessibility / responsive** audits have not been run with a browser tool yet. **FE-1 (P2):** run accessibility (keyboard/semantic/contrast) and responsive passes; **FE-2 (P3):** consolidate the design tokens into `docs/design/DESIGN_SYSTEM.md`.

---

## 11. Testing gaps

- *Strength:* 52 Vitest spec files; CI runs the full suite; chaos/QA tooling exists.
- **TEST-1 (P2):** Add explicit security regression tests for SEC-1/SEC-2 (production fail-closed) once fixed.
- **TEST-2 (P2):** Verify coverage of failure scenarios the brief emphasizes: malformed/oversized events, duplicate events, DB failure, retry/backoff, rate limiting, graceful shutdown. No coverage report generated in Phase 0 (`test:cov` exists).
- **TEST-3 (P3):** No end-to-end sender↔receiver test in CI (cross-project; the live walkthrough is still manual/pending).

---

## 12. Documentation gaps

- *Strength:* unusually rich `docs/` (ARCHITECTURE, DATABASE, SECURITY, THREAT_MODEL, RELIABILITY, DEPLOYMENT, SRE_RUNBOOK, BACKUP_RESTORE, EVENT_CONTRACTS, ADRs) + `AGENTS.md` + a 50 KB master engineering doc.
- **DOC-1 (P1):** `.env.example` is the primary doc gap (SEC-4).
- **DOC-2 (P2):** No root **`CLAUDE.md`** and no `.claude/` config yet (see §15).
- **DOC-3 (P3):** The brief's requested audit docs (`SECURITY_REVIEW.md`, `LOG_PIPELINE.md`, `DATABASE_DESIGN.md`, `DEPLOYMENT.md`, `RECOVERY.md`, `PERFORMANCE_REVIEW.md`, `PRODUCTION_READINESS.md`) don't all exist under the requested paths — several overlap with existing `docs/` files and should be reconciled, not duplicated.

---

## 13. Technical debt (observed)

- Insecure-default-secret pattern (SEC-1/2/3) — fail-open config.
- Validation inconsistency (SEC-8).
- A few stray root artifacts (`attedance sytsem chat gprt.docx`, `prompts/`, `attendance-platform-ai-agent-kit-original/`) that look like scratch material rather than product code — candidates for a `/_archive` or removal (confirm first).
- `SESSION_CONTEXT.md` + `AGENTS.md` + master-engineering doc overlap; a concise `CLAUDE.md` should point to the canonical ones rather than add a 4th source of truth.

---

## 14. Production-readiness assessment (summary; full matrix → `PRODUCTION_READINESS.md` in a later phase)

| Category | State |
|---|---|
| Security | **PARTIAL** — strong guards, but P0 fail-open secrets + incomplete `.env.example` block "ready" |
| Reliability | **PARTIAL** — outbox + graceful shutdown good; backpressure/DLQ need verification |
| Database | **PARTIAL** — solid schema; rollback/retention/partitioning to confirm |
| Infrastructure | **PARTIAL** — Docker/k8s/monitoring present; hardening + image scan unverified |
| Quality (tests) | **PARTIAL** — good footprint; security/failure-mode coverage + coverage report pending |
| UI/UX | **NOT VERIFIED** — needs a11y/responsive pass with a browser tool |

---

## 15. Prioritized recommendations (what to do, in order)

**P0 (do first, tiny + high-impact):**
1. SEC-1 — JWT secret: fail closed in production.
2. SEC-2 — Webhook master key: fail closed in production.

**P1:**
3. SEC-3 — DB password: require in production.
4. SEC-4 / DOC-1 — complete `.env.example` with all required secrets (commented placeholders only).

**P2:**
5. SEC-6 — dependency scanning + Dependabot in CI.
6. SEC-7 — broaden rate limiting (auth + ingestion).
7. SEC-8 — standardize input validation.
8. REL-2 / DB-2 — verify backpressure, pool sizing, keyset pagination (measure first).
9. INF-1/2 — Dockerfile hardening + CI image build/scan.
10. FE-1 — accessibility/responsive audit with a browser tool.

**P3:** retention/partitioning, DLQ confirmation, E2E sender↔receiver test, repo cleanup.

### Recommended Claude Code configuration (Phase 1 — needs approval before creating)
- **`CLAUDE.md` (concise):** point to `AGENTS.md` + `docs/ARCHITECTURE.md` + this audit; state the non-negotiables (MySQL not Postgres, NestJS/Fastify not Express, simulated-payments-only, fail-closed secrets, tenant isolation, outbox idempotency).
- **First agents to create (focused, most are read-only):** `architect`, `security-engineer`, `database-engineer`, `log-pipeline-engineer`, `backend-engineer`, `test-engineer`, `code-reviewer`. Defer the UI set (`ui-designer`, `ux-designer`, `accessibility-specialist`, `visual-qa`) until the frontend phase.
- **First skills:** `security-audit`, `implement-feature`, `test-and-verify`, `review-pr`, `log-pipeline` — adapt the brief's generic skill list to the actual stack (Vitest/mysql2/NestJS, not Jest/pg/Express).
- **Hooks:** keep minimal — a session-context printer and a pre-commit lint/typecheck reminder. **No** auto-deploy/auto-delete/db-reset hooks.
- **MCP:** none required to start; GitHub (PRs) and a read-only MySQL inspector are the only candidates, and only with approval + least privilege.

### Suggested implementation phases & dependencies
Phase 1 (Claude config) → **Phase 2 (P0/P1 security)** [independent, start immediately after approval] → Phase 3 (log-pipeline reliability) → Phase 4 (DB/backend) → Phase 5 (Docker/DevOps + CI scanning) → Phase 6 (frontend/UX, needs browser tool) → Phase 7 (testing/verification) → Phase 8 (consolidated production-readiness). Each phase small, tested, reported.

---

**Guiding principles honored:** evidence-based (every finding cites a file), no rewrite proposed, working functionality preserved, no secrets printed, no code changed in Phase 0. **Awaiting your review/approval before any application modification.**
