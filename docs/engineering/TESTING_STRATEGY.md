# Testing Strategy (Phase 7)

Runner: **Vitest 3** (`*.spec.ts`). CI (`.github/workflows/ci.yml`) runs, repo-wide, in order: **lint → typecheck → test → build** on Node 22, plus a dependency-scan job and a Docker build-verification job.

## 1. Current footprint (measured 2026-12-09)
All suites run and **passing — 0 failures** (run per-package directly; see §4):

| Area | Tests | Area | Tests |
|---|---:|---|---:|
| `apps/api` | 291 | `adapter-hikvision` | 15 |
| `apps/dashboard` | 9 | `adapter-suprema` | 13 |
| `config` | 12 | `adapter-zkteco` | 14 |
| `integration` | 22 | `adapter-anviz` | 4 |
| `database` | 13 | `collector` | 11 |
| `security` | 16 | `logging` | 4 |
| `contracts` | 17 | `observability` | 2 |
| `qa-engine` | 5 | `kafka` | 1 |
| `simulator` | 7 | `redis` | 3 |
| | | **Total** | **≈459** |

## 2. What is covered (by layer)
- **Unit/domain:** normalizer, webhook signing (incl. the Phase 2 production fail-closed guards), outbox routing/filtering, config schema + fail-closed secrets/CORS, vendor adapters (parsing/normalization), contracts (event schemas).
- **API (NestJS):** auth/handoff, RBAC/permissions, tenant isolation (cross-tenant → 404), integrations lifecycle, recovery/redeliver, punches (incl. purge/delete cascade), plans/entitlements, payments (simulated), mappings bulk import.
- **Reliability:** outbox retry classification + the Phase 3 silent-data-loss guard (lookup failure leaves event PENDING); chaos harness (`qa-engine`, `pnpm test:chaos`).

## 3. Priority gaps (recommended next tests)
- **Coverage %:** not yet measured repo-wide. Run `pnpm test:cov` and set a baseline threshold per package.
- **Failure-mode breadth:** add explicit cases for oversized/malformed ingest payloads, DB-failure during dispatch finalize, rate-limit enforcement, and graceful-shutdown draining.
- **E2E sender↔receiver:** currently manual (the live cross-app walkthrough). No automated end-to-end test in CI (cross-project).
- **Frontend:** 9 dashboard tests; **no accessibility/responsive/visual tests** — those belong to Phase 6 and need a browser tool (not claimed verified here).

## 4. How to run (local)
```
pnpm test                      # repo-wide (CI path)
pnpm --filter @attendance/<pkg> test
pnpm test:cov                  # coverage
pnpm test:chaos                # chaos suite (qa-engine)
```
**Local-memory note:** this workstation is memory-pressured; the `pnpm`/`turbo` wrappers can hit "Fatal process OOM". The reliable per-package invocation used for the numbers above is:
```
cd <pkg> && npx vitest run --pool=forks --poolOptions.forks.singleFork=true
```
CI (clean runner) uses the normal `pnpm run test`.

## 5. Rules (enforced by the test-engineer agent / skill)
Deterministic, mock external I/O (no real DB/network/secrets); test behavior/contracts not implementation; never weaken or delete a failing test to go green; **never report a suite as passing unless it actually ran and passed**; label hardware-dependent behavior as implemented / auto-tested / requires-real-device.
