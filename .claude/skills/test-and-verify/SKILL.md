---
name: test-and-verify
description: Use after making changes, to run the right Vitest suites + lint + typecheck + build and report honest, evidence-based results. Also for writing new tests for failure modes and security regressions.
---

# Test & Verify

Runner: **Vitest** (`*.spec.ts`). CI order: lint → typecheck → test → build.

## When to use
After any code change, before declaring done; or when adding coverage for failure modes.

## Steps
1. Identify affected packages (changed files → their `@attendance/<pkg>`).
2. Run focused first: `pnpm --filter @attendance/<pkg> test`.
3. Then quality gates: `pnpm --filter @attendance/<pkg> typecheck` and `lint`.
4. At milestones / before merge: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build` (repo-wide).
5. Coverage when asked: `pnpm test:cov`.
6. Review the diff for unintended modifications.

## Prioritized test targets (audit)
Production fail-closed secrets; malformed/oversized events; duplicate events (idempotency); DB failure; retry/backoff; rate limiting; graceful shutdown; authZ + tenant isolation; error responses.

## Rules
- Deterministic; mock external I/O (no real DB/network/secrets).
- Never weaken/delete a failing test to go green — fix the cause or report it.
- **Never claim a test passed unless it actually ran and passed.** Report any suite you could not run and why (e.g. needs real device/infra).

## Evidence to report
Exact commands run + pass/fail counts; list of files verified; remaining gaps labeled (implemented / auto-tested / requires real-device validation).
