---
name: review-pr
description: Use to review a diff, branch, or PR before merge for correctness, security, tenant isolation, contract/migration compatibility, and regressions. Read-only review that produces ranked findings.
---

# Review PR / Diff

See `docs/PR_REVIEW_CHECKLIST.md`, `AGENTS.md`.

## When to use
Reviewing changes before merge (local diff, branch, or GitHub PR via `gh`).

## Steps
1. Get the diff (`git diff`, branch compare, or `gh pr diff`). Read every changed file in context.
2. Check, in order of severity:
   - **Correctness** — logic/edge cases; give a concrete failure scenario per suspected bug.
   - **Security** — no fail-open secrets, parameterized SQL, no leaked internals, secrets never logged.
   - **Tenant isolation** — new queries use `tenantScope`; cross-tenant → 404.
   - **Compatibility** — event/API/schema contracts backward-compatible; migrations forward-only.
   - **Reliability** — timeouts/retry/classification; idempotency; no exactly-once claims.
   - **Scope & tests** — no unrelated refactors/unintended edits/new deps; meaningful tests added; CI would pass.
3. Verify read-only where cheap: `pnpm --filter <pkg> typecheck`.

## Must NOT
Edit code (review only). Approve with unresolved important issues.

## Evidence to report
Findings ranked most-severe first: severity (important / pre_existing / nit) · `file:line` · defect · failure scenario · suggested fix. State what you verified vs assumed. (Use the repo's `/code-review` skill for the heavier multi-agent pass when the user asks.)
