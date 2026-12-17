---
name: implement-feature
description: Use when adding or changing a backend feature in apps/api (NestJS/Fastify) or a package. Enforces the understand → plan → implement → verify → report workflow, existing conventions, and tenant/security safety.
---

# Implement Feature

Stack: NestJS 11 / Fastify 5, TypeScript strict, mysql2 raw SQL. See `CLAUDE.md`, `AGENTS.md`.

## When to use
Any non-trivial backend feature/fix in `apps/api` or `packages/*`.

## Workflow
1. **Understand** — read the target module + a sibling module to copy conventions; identify dependencies/side effects; check event/API contracts.
2. **Plan** — state the change, affected files, risks, tests required. Prefer the smallest safe implementation. For architecture/contract changes, stop and propose an ADR.
3. **Implement** — follow existing module shape (controller/service/dto/module); `@RequirePermissions` + `tenantScope`; validate untrusted input; audit sensitive mutations; TS strict (no `any`, `unknown` for external payloads).
4. **Verify** — typecheck + lint + focused tests; review the diff; confirm no unrelated changes.
5. **Report** — Changed · Why · Files · Tests + results · Security/tenant implications · Risks · Next steps.

## May change
The feature's module files; a new migration (forward-only, next number) via the `database-engineer` rules; new/extended Vitest specs.

## Must NOT change
Public API/event contracts (without approval), auth architecture, other modules' internals, dependencies (without approval). No destructive DB ops. No real payment gateways (simulated only).

## How to test
`pnpm --filter @attendance/api typecheck && lint && test` (focused specs during dev; broader suite before done).

## Evidence to report
Commands actually run + their results. Never mark unverified work complete.
