---
name: log-pipeline
description: Use when reviewing or changing the punch ingestion → transactional outbox → signed webhook → delivery_attempts pipeline. Guards against silent data loss; enforces at-least-once + idempotency; never claims exactly-once.
---

# Log / Punch Pipeline

See `docs/RELIABILITY.md`, `docs/INTEGRATION_DISPATCHER.md`, `AGENTS.md`. Flow: device/adapter/collector → `attendance_logs` (+ `raw_punch_logs`) → `outbox_events` → outbox dispatcher (signs Ed25519/HMAC, `packages/integration`) → POST to tenant `integrations` → `delivery_attempts`. Recovery: `apps/api/src/modules/recovery`.

## When to use
Ingestion endpoints, normalization, outbox dispatch, retries, duplicate handling, delivery recovery, or shutdown behavior.

## Inspect
- Ingest + validation path; `packages/integration/src/outbox/*` and `webhook/*`; `modules/punches` + `modules/recovery`; dispatcher retry/backoff; shutdown hooks in `apps/api/src/main.ts`.

## Checklist
- Bounded queues / backpressure; request-size + rate limits.
- Retry = exponential backoff + jitter; classify **retryable vs permanent** (don't retry invalid creds / malformed permanent payloads).
- Idempotency via `event_id`/`event_fingerprint`; consumers tolerate duplicates; DB uniqueness is the final barrier.
- Outbound delivery NOT inside the attendance DB transaction.
- Failure isolation (one device/tenant/integration can't block others); DLQ / failed-state for permanent failures; graceful shutdown; crash recovery.
- No silent discard of raw events; preserve original timestamps + raw payloads; unknown vendor values → `UNKNOWN` keeping raw metadata.

## May change
`packages/integration/*`, `modules/punches`, `modules/recovery` — additive/backward-compatible.

## Must NOT
Break existing dispatcher behavior or event contracts; **claim exactly-once**; discard raw data.

## How to test
`pnpm --filter @attendance/integration test` + focused `apps/api` specs; `packages/simulator` / `qa-engine` for load/chaos.

## Evidence to report
Failure modes addressed, explicit delivery-guarantee statement (at-least-once), tests/sims run + results, remaining risks. Document in `docs/engineering/LOG_PIPELINE.md` when asked.
