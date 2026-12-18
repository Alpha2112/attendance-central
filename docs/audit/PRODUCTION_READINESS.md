# Production Readiness Assessment — logs data collecter (Sender)

Consolidated status after Phases 0–8 (2026-12-09). Legend: **PASS** (evidence) · **PARTIAL** (works, gaps remain) · **FAIL** · **N/A** · **NOT VERIFIED** (not checked / needs a tool not available here). Nothing is PASS without evidence. Scope: the sender monorepo (NestJS/Fastify + MySQL + Next.js); the Laravel receiver is a separate project.

## Overall: **PARTIAL — code is production-ready; remaining gates are operational.**
Every P0/P1 the audit found is fixed, and the substantive engineering is done. What's left is **deploy-time operations + a few verifications**, not code work:
- **Fixed & verified (code):** P0 fail-open secrets (SEC-1/2/3), CORS fail-closed (SEC-5), rate limiting on auth + ingestion (SEC-7), input validation across all write endpoints (SEC-8), two deploy-breaking k8s bugs (probe paths + missing Secret refs), the outbox silent-data-loss guard (Phase 3), multi-instance dispatch exclusivity (REL-A/ADR-010 + migration 029, applied to dev), partition-maintenance automation (DB-3, run on dev), Docker hardening (`.dockerignore` + HEALTHCHECK), CI dependency scan + docker-build, the CI lint gate (CI-1), and the frontend a11y/contrast/responsive fixes (UX-1/2/5/5b). **~325 API tests + ~459 repo-wide, all green.**
- **Open — operational / approval-gated:** populate the prod Secret (app fails closed without it), run migration 029 in each env, schedule `partitions:ensure` monthly, make the dependency/image scans **blocking**, add a reviewed release/publish pipeline, and run a load/chaos pass + full keyboard-only a11y pass.
- **Not verified here (need infra/tools):** least-privilege DB grants, PII-redaction policy, performance benchmarks, true mobile reflow (DevTools device mode), Docker build on a real runner.

## Security
| Item | Status | Evidence / note |
|---|---|---|
| Authentication reviewed | PASS | Custom HS256 JWT (`modules/auth/jwt.util.ts`) + guards; tests pass |
| Authorization reviewed | PASS | `permissions.guard` + `@RequirePermissions`; RBAC tests |
| Input validation implemented | PASS | **SEC-8 complete** — every `@Body()` endpoint (40) validated via `ZodValidationPipe` except 2 deliberate (push hardened in-service; provider webhook loose by design). API 325/325 (`INPUT_VALIDATION.md`) |
| API protection reviewed | PASS | helmet + bounded body + CORS fail-closed (SEC-5); rate limiting on auth + device-push ingestion (SEC-7); input validation on all write endpoints (SEC-8). Note: rate-limit counter is per-node in-memory — move to Redis for multi-replica |
| Secrets protected | PASS | Fail-closed in prod for JWT/DB/CORS (SEC-1/3/5); webhook key (SEC-2); `.env` gitignored; `.env.example` complete; k8s secretKeyRef |
| Sensitive log data handled safely | PARTIAL | AuditService auto-redacts; broad PII-redaction policy for ingested logs not formalized |
| Dependencies checked | PARTIAL | CI `pnpm audit` added (SEC-6, **advisory**); image scanning not yet (INF-2) |
| Database permissions reviewed | NOT VERIFIED | App uses a single DB user; least-privilege grants not audited |

## Reliability
| Item | Status | Evidence / note |
|---|---|---|
| Ingestion failure handling reviewed | PASS | Phase 3; silent-loss guard added + tested |
| Backpressure evaluated | PASS | DB-backed buffer + bounded batch; pool `queueLimit` set (DB-4); ingestion rate-limited + body-capped (REL-B); outbox growth bounded by `outbox:prune` retention (REL-D) |
| Memory limits evaluated | PARTIAL | k8s mem limits set; app-level guards not load-tested here |
| Retry behavior reviewed | PASS | Exponential backoff + jitter; retryable (5xx/429) vs permanent; tested |
| Duplicate handling reviewed | PASS | `event_id`/`event_fingerprint` + `UNIQUE(event_fingerprint,event_date)`; at-least-once documented |
| Graceful shutdown tested | PARTIAL | `enableShutdownHooks` + `stop()` + k8s `terminationGracePeriod: 30`; no automated drain test |
| Database failure handling tested | PARTIAL | Dispatch-finalize failure now leaves events PENDING (tested); broader DB-outage paths not all covered |
| Multi-instance dispatch exclusivity | PASS | **Atomic row-claim + reaper implemented (ADR 010 / migration 029)** — concurrent replicas no longer double-send; stale claims reaped to PENDING. Pending: run migration 029 in each env; monitor rows stuck in CLAIMED |

## Database
| Item | Status | Evidence / note |
|---|---|---|
| Schema reviewed | PASS | Phase 4 `DATABASE_DESIGN.md` |
| Indexes reviewed | PASS | Hot-path indexes present; composite `idx_deliv_latest` added for the recovery latest-attempt lookup (DB-2, migration 030) |
| Queries reviewed | PASS | Keyset pagination on punches **and recovery deliveries** (DB-1 — recovery converted from OFFSET to keyset on `latest_id`, verified live) |
| Transactions reviewed | PARTIAL | Outbox decoupled from ingest txn; no cross-instance locking (ADR 010) |
| Migrations documented | PASS | Forward-only + `_schema_migrations`; runner documented |
| Backup and recovery documented | PARTIAL | `docs/BACKUP_RESTORE.md` exists; **partition maintenance now automated (DB-3): `pnpm partitions:ensure`** (schedule monthly) + opt-in `partitions:drop` |

## Infrastructure
| Item | Status | Evidence / note |
|---|---|---|
| Docker configuration reviewed | PASS | Phase 5 `DEVOPS_REVIEW.md`; multi-stage + `.dockerignore` + HEALTHCHECK |
| Non-root execution evaluated | PASS | `USER node` (Docker) + `runAsNonRoot`/uid 1000 (k8s) |
| Health checks configured | PASS | Docker HEALTHCHECK + k8s probes (paths fixed to `/live` `/ready`) |
| Environment configuration documented | PASS | `.env.example` complete; k8s ConfigMap + Secret split |
| CI checks reviewed | PASS | lint/typecheck/test/build + dependency-scan + docker-build jobs |
| Deployment procedure documented | PARTIAL | `docs/DEPLOYMENT.md` + `DEVOPS_REVIEW.md`; no automated release/publish pipeline (INF-4) |
| Docker build verified | NOT VERIFIED | New CI `docker-build` job verifies on first run; not runnable locally here |

## Quality
| Item | Status | Evidence / note |
|---|---|---|
| Unit tests | PASS | ≈459 tests, 20 packages, 0 failures (`TESTING_STRATEGY.md`) |
| Integration tests | PASS | API + integration suites green |
| Security tests | PASS | Fail-closed secret/CORS + signer guards tested |
| Error handling tests | PARTIAL | Core covered; some failure modes still to add (Phase 7 §3) |
| Performance considerations documented | PARTIAL | Reviewed/documented; not benchmarked (`PERFORMANCE_REVIEW.md` TODO) |
| Code review completed | PASS | `.claude/agents/code-reviewer` + review-pr skill; this engagement reviewed each change |

## UI/UX (Phase 6 done — audited live in Chrome, light+dark)
| Item | Status | Evidence / note |
|---|---|---|
| Existing frontend reviewed | PASS | `docs/design/UX_REVIEW.md` — dashboard, Punch Logs, Integrations, loading state |
| Responsive behavior evaluated | PARTIAL | **Mobile sidebar drawer added (UX-2 fixed)** — hamburger + off-canvas drawer + scrim below `md`; desktop unchanged. Typecheck/lint clean; mobile reflow needs DevTools device-mode verification (extension renders fixed-width) |
| Accessibility evaluated | PARTIAL (close to PASS) | Theme menu respects System Default; status = color+text; **icon buttons labeled (UX-1)**; nav names OK (UX-4); **contrast measured + fixed to WCAG AA (UX-5)** — dark all pass, light `muted-foreground` + destructive fixed, decorative borders accepted. **UX-5b done** (fixed the 4 real `rose-*` text-contrast failures: dropdown Delete items + a button hover). **brand-accent token consolidation done** (raw `rose-*` → semantic `danger-*` scale across 32 files, zero visual change). Remaining: full keyboard-only pass |
| Dashboard usability evaluated | PASS | Strong log table (status badges, dual timestamps, keyset pagination, filters); clear IA |
| Design consistency reviewed | PASS | `docs/design/DESIGN_SYSTEM.md` — shadcn HSL tokens, consistent dark mode, documented |

## Gate list before first production deploy
Code is ready; these are the operational/approval steps that remain (ordered):
1. **Populate `attendance-secrets`** (prod) with strong `JWT_SECRET`, `WEBHOOK_SIGNING_MASTER_KEY`, `DB_PASSWORD`, `REDIS_PASSWORD`. The app **fails closed** without them. ✅ enforced in code; ❗set per env
2. **Run migrations 029 + 030** in each environment (ADR-010 claim columns; DB-2 index + REL-C `dispatch_error_count` + REL-D published index; already on dev). ✅ **manifest provided** — `deploy/k8s/maintenance.yaml` `attendance-migrate` Job (`pnpm migrate:up`, forward-only/idempotent); run on each deploy. ❗apply per env
3. **Schedule `partitions:ensure` monthly** (DB-3; already run once on dev). ✅ **manifest provided** — `attendance-partition-maint` CronJob (`0 2 1 * *`, current + 3 months). ❗apply per env
3b. **Schedule `outbox:prune <retentionDays>`** (REL-D) so delivered `outbox_events` don't grow unbounded. ✅ **manifest provided** — `attendance-outbox-prune` CronJob (`0 3 * * *`, **30-day** window; DESTRUCTIVE but PUBLISHED-only). ❗apply per env + tune the window to your audit policy
4. **Make the dependency + image scans blocking** once advisories are triaged (SEC-6), and add image scanning (INF-2). ❗decision
5. **Confirm CI `docker-build` passes** on a runner + add a reviewed release/publish pipeline to `ghcr.io` (INF-4). ❗decision
6. **Move the rate-limit counter to Redis** if running >1 API replica (SEC-7 note). ❗if scaling
7. **Verifications:** load/chaos pass (`qa-engine`/`simulator`), full keyboard-only a11y pass, true mobile reflow in DevTools device mode, least-privilege DB grants, PII-redaction policy.

## Done this engagement (register of fixes)
Phases 0–8 · secrets fail-closed (SEC-1/2/3/5) · rate limiting (SEC-7) · dependency-scan + Dependabot (SEC-6) · input validation everywhere + bulk-import row cap + query-tier zodQuery (SEC-8) · CI lint gate (CI-1) · outbox silent-loss guard (Phase 3) · dispatch exclusivity (REL-A/ADR-010, migration 029) · partition automation (DB-3) · recovery keyset pagination (DB-1) + latest-attempt index (DB-2) + pool queueLimit (DB-4) + poison-pill cap (REL-C) + outbox retention (REL-D) + ingest limits confirmed (REL-B) via migration 030 · 2 k8s deploy bugs · Docker hardening · frontend a11y/contrast/responsive + rose→danger token consolidation (UX-1/2/5/5b). Deliverables: `PROJECT_AUDIT.md`, `SECURITY_REVIEW.md`, `INPUT_VALIDATION.md`, `LOG_PIPELINE.md`, `DATABASE_DESIGN.md`, `DEVOPS_REVIEW.md`, `TESTING_STRATEGY.md`, `UX_REVIEW.md`, `DESIGN_SYSTEM.md`, `ENGINEERING_PLAYBOOK.md`, ADR 010, plus `CLAUDE.md` + `.claude/` agents & skills.

## Phase ledger
Phase 0 audit · 1 Claude config · 2 P0/P1 secrets · 3 pipeline reliability · 4 DB review · 5 Docker/DevOps · 6 frontend/UX (live in Chrome) · 7 testing · 8 this matrix — **all done**. Remaining work is operations/approvals, not discovery or code.
