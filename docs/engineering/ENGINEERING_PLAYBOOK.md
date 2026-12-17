# Engineering Playbook — logs data collecter (Enterprise Attendance Platform · Sender)

> Project-matched version of the generic "enterprise-ready" master prompt. Where the generic prompt and this repo disagree, **this document (and the repo) win.** Companion to [`CLAUDE.md`](../../CLAUDE.md), [`AGENTS.md`](../../AGENTS.md), and the audit [`docs/audit/PROJECT_AUDIT.md`](../audit/PROJECT_AUDIT.md).

## 0. Corrections vs. the generic prompt (existing stack is authoritative)
| Generic prompt said | This project actually is |
|---|---|
| Express.js | **NestJS 11 on Fastify 5** (`apps/api`) |
| PostgreSQL / `pg` | **MySQL 8.4 via `mysql2`** (raw SQL, custom migration CLI) — no Postgres, no ORM |
| Plain JavaScript | **TypeScript** (strict) |
| Jest | **Vitest** |
| "discover the frontend" | **Next.js 15 / React 19** (`apps/dashboard`) |
| Single app | **pnpm + Turborepo monorepo** (`apps/*`, `packages/*`) + a separate Laravel receiver (`../attendance system/`) |
| Generic log collector | Attendance **device-punch** ingest → normalize → **signed-webhook transactional-outbox** delivery to HRMS receivers |

## 1. Role
One focused senior engineer (plus delegated subagents when a task clearly benefits). Specialties are modeled as the agents in `.claude/agents/` — use the relevant one, not all at once. Token efficiency is a hard requirement.

## 2. Architecture (authoritative summary)
`apps/api` (30 NestJS modules) · `apps/dashboard` (39 Next.js pages) · `packages/{database,integration,contracts,config,kafka,redis,logging,observability,security,collector,adapter-*,simulator,qa-engine}`. Data flow: device/adapter/collector → `attendance_logs`(+`raw_punch_logs`) → `outbox_events` → signed dispatch (Ed25519/HMAC) → tenant `integrations` endpoint → `delivery_attempts`; `modules/recovery` monitors + resends. Multi-tenant: JWT + RBAC guards + `tenantScope`; per-tenant subdomains.

## 3. Golden rules (supersede the generic prompt's)
1. **Audit before changing**; smallest safe change; no unrelated refactors.
2. **Secrets fail CLOSED in production**; never print/commit/log secrets.
3. **Tenant isolation** on every query (`tenantScope`); cross-tenant → 404.
4. **Outbox = at-least-once + idempotent**; never claim exactly-once.
5. **Simulated payments only.**
6. **Backward-compatible, forward-only migrations**; never edit an applied migration.
7. **Approval required** before: deleting files/data, dropping tables, destructive migrations, auth/architecture changes, new infra deps, MCP installs, deploys, publishing images, changing live env, or anything irreversible.
8. **Evidence-based reporting**; never mark unverified work done; never hide failing tests.

## 4. Quality gates (this repo's actual commands)
```
pnpm --filter @attendance/<pkg> typecheck | lint | test     # Vitest; focused during dev
pnpm typecheck | lint | test | build                        # repo-wide at milestones (matches CI)
pnpm migrate:status                                         # inspect; migrate:up only when asked
```
CI (`.github/workflows/ci.yml`): pnpm install → lint → typecheck → test → build on Node 22.

## 5. Agents & skills (created — adapt, don't duplicate)
`.claude/agents/`: architect, security-engineer, code-reviewer (read-only) · database-engineer, log-pipeline-engineer, backend-engineer, test-engineer. `.claude/skills/`: security-audit, implement-feature, test-and-verify, review-pr, log-pipeline. **Deferred to the frontend phase:** ui-designer, ux-designer, accessibility-specialist, visual-qa, dashboard-design, responsive-audit, design-system.

## 6. Security priorities (from the audit)
P0: fail-closed `JWT_SECRET` (`packages/config/src/schemas/api.schema.ts`) and `WEBHOOK_SIGNING_MASTER_KEY` (`packages/integration/src/webhook/webhook-signer.ts`). P1: `DB_PASSWORD` default; complete `.env.example`. P2: CORS `*`, CI dependency scanning, rate-limit breadth, systematic input validation. Fix pattern = require in production + reject the known placeholder; **keep the dev default for non-production**.

## 7. Log-pipeline reliability (the "log collector" section, matched)
Review ingest → outbox → dispatch → delivery for bounded queues/backpressure, request-size + rate limits, backoff+jitter retries, retryable-vs-permanent classification, idempotency (`event_id`/`event_fingerprint`), outbound-not-in-DB-txn, failure isolation, DLQ/failed-state, graceful shutdown, crash recovery, no silent discard, preserve raw payloads/timestamps, unknown→`UNKNOWN`. Document in `docs/engineering/LOG_PIPELINE.md`.

## 8. Database (MySQL, not Postgres)
Raw SQL migrations `packages/database/src/migrations/NNN_*.sql` (forward-only, `_schema_migrations`). Review indexes, FKs, transactions, keyset pagination (no large OFFSET), pooling (`DB_CONNECTION_LIMIT`), retention/partitioning for large log tables. No destructive migrations without approval. Document in `docs/architecture/DATABASE_DESIGN.md` (reconcile with existing `docs/DATABASE.md`).

## 9. Docker / DevOps
Per-app Dockerfiles (`apps/*/Dockerfile`, `deploy/docker/*`), k8s (`deploy/k8s`), monitoring (`deploy/monitoring`, `docker-compose.monitoring.yml`). Harden: multi-stage, non-root, minimal base, healthchecks, resource limits; add CI dependency + image scanning. Never deploy/publish without approval. Docs: `docs/operations/DEPLOYMENT.md`, `docs/operations/RECOVERY.md` (reconcile with existing `docs/DEPLOYMENT.md`, `docs/BACKUP_RESTORE.md`, `docs/SRE_RUNBOOK.md`).

## 10. Frontend (Next.js — review, don't redesign)
Preserve Next.js 15/Tailwind. Run a11y/responsive passes with a browser tool; consolidate tokens into `docs/design/DESIGN_SYSTEM.md`. Note: dashboard runs on `http://*.lvh.me` (non-secure) → clipboard via `@/lib/clipboard`.

## 11. Testing (Vitest)
Build on existing 52 specs. Cover: production fail-closed secrets, malformed/oversized events, duplicates, DB failure, retry/backoff, rate limiting, graceful shutdown, authZ + tenant isolation. Deterministic, mock I/O, never fake passes. Docs: `docs/engineering/TESTING_STRATEGY.md`.

## 12. Implementation phases (matched)
- **Phase 0** — audit ✅ (`docs/audit/PROJECT_AUDIT.md`).
- **Phase 1** — Claude Code foundation ✅ (`CLAUDE.md`, `.claude/`).
- **Phase 2** — P0/P1 security (fail-closed secrets, `.env.example`). ← current.
- **Phase 3** — log-pipeline reliability.
- **Phase 4** — DB/backend quality.
- **Phase 5** — Docker/DevOps + CI scanning.
- **Phase 6** — frontend/UX (needs browser tool).
- **Phase 7** — testing/verification + coverage.
- **Phase 8** — consolidated production-readiness (`docs/audit/PRODUCTION_READINESS.md`).

Each phase: small, tested, reported, approved before the next destructive step.
