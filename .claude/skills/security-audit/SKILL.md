---
name: security-audit
description: Use when auditing or hardening application security in this sender repo — auth/authz, secret handling (fail-closed), tenant isolation, injection, webhook signing, CORS/headers, rate limiting, or dependency vulnerabilities. Read-only investigation; fixes only when explicitly asked.
---

# Security Audit

Stack: NestJS/Fastify + MySQL(mysql2) + custom HS256 JWT + Ed25519/HMAC webhook signing. See `docs/THREAT_MODEL.md`, `docs/SECURITY.md`, `docs/audit/PROJECT_AUDIT.md`.

## When to use
Security reviews, pre-release hardening, or implementing an approved security fix.

## Inspect
- `packages/config/src/schemas/*.ts` — secret defaults (fail-open?).
- `packages/integration/src/webhook/webhook-signer.ts` — signing key source + default.
- `apps/api/src/modules/auth/*` — JWT + guards; `main.ts` — helmet/cors/body limit.
- Query sites for `tenantScope`; controllers for input validation; `.env.example` vs secrets used in code.

## Steps
1. Enumerate secrets and confirm each **fails closed in production** (required var + rejects the known placeholder; dev default kept for non-prod only).
2. Check authZ on every mutating/sensitive route; check tenant scoping (cross-tenant → 404).
3. Check parameterized SQL (mysql2 `?`), input validation on untrusted payloads, error non-leakage, CORS allow-list, rate-limit breadth.
4. Run/advise `pnpm audit` for dependency CVEs.
5. Classify each finding P0–P3 with `file:line` evidence.

## May change (only when asked to fix)
`packages/config/src/schemas/*`, `webhook-signer.ts`, guard/middleware wiring, `.env.example` (placeholders only), CI workflow.

## Must NOT change
Auth architecture (without approval), tenant model, event contracts. **Never print real secret values.** Never remove a dev default — only add production enforcement.

## How to test
`pnpm --filter @attendance/config test`, `pnpm --filter @attendance/integration test`, `pnpm --filter @attendance/api test`; add a Vitest spec proving production fail-closed.

## Evidence to report
Findings table (ID · severity · `file:line` · risk · fix · verification). Write consolidated results to `docs/security/SECURITY_REVIEW.md` when asked.
