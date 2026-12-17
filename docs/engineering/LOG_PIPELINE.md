# Log / Punch Pipeline — Architecture, Reliability & Delivery Guarantees

Companion to [`docs/RELIABILITY.md`](../RELIABILITY.md), [`docs/INTEGRATION_DISPATCHER.md`](../INTEGRATION_DISPATCHER.md), [`AGENTS.md`](../../AGENTS.md). Covers the sender's punch ingestion → signed-webhook delivery pipeline.

## 1. Architecture & data flow
```
device (Hikvision/Suprema/ZKTeco/Anviz)
  → adapter/collector  (packages/adapter-*, packages/collector)
  → attendance_logs  (+ raw_punch_logs: original device payload & timestamps preserved)
  → outbox_events    (transactional outbox; status PENDING, payload JSON, event_id = fingerprint)
  → OutboxDispatcher.processBatch()  (packages/integration/src/outbox/outbox.dispatcher.ts)
      → getSubscribers(eventType, organizationId)   # ACTIVE integrations scoped to the event org
      → matchesFilter(...)                          # branchId / deviceCode / punchType routing
      → WebhookDispatcher.dispatch(...)             # sign (Ed25519/HMAC) + HTTP POST
      → delivery_attempts  (per integration × event × attempt)
  → receiver endpoint (separate Laravel app; dedupes on X-Attendance-Event-Id)
```
Recovery/monitoring: `apps/api/src/modules/recovery` + the `/recovery` dashboard page (manual, idempotent resend).

## 2. Delivery guarantees (honest)
- **At-least-once.** An event can be delivered more than once (retries, multi-instance polling, manual resend). **Not exactly-once.**
- **Idempotency is the receiver's job.** Every POST carries `X-Attendance-Event-Id` (= `event_id`/`event_fingerprint`); the receiver must dedupe on it. DB-level uniqueness on the receiver is the final barrier.
- **Ordering is not guaranteed** across events (batch + per-subscriber retry timing). Consumers must not assume order.

## 3. Reliability properties (as built)
| Property | Status | Where |
|---|---|---|
| Bounded work per cycle | ✅ `LIMIT ?` (poll batch 25) | `outbox.dispatcher.ts` processBatch/start |
| Non-overlapping poll loop | ✅ `setTimeout` re-arm only after a batch finishes | `start()` |
| Retry w/ exponential backoff + jitter | ✅ base 1s, cap 60s, ±20% jitter | `webhook.dispatcher.ts` calculateNextRetry |
| Retryable vs permanent classification | ✅ 2xx=success; 5xx/429=retryable; other 4xx=permanent; network/timeout=retryable | `dispatch()` |
| Per-request timeout | ✅ per-integration `timeoutMs` (default 10s) | executeHttpRequest |
| Failure isolation | ✅ per-event try/catch; one bad event never aborts the batch | processBatch |
| Dead-letter on exhaustion | ✅ Kafka DLQ topic on max-retries-exceeded | processBatch |
| Graceful shutdown | ✅ `stop()` clears the poll timer; API `enableShutdownHooks` | dispatcher + `apps/api/main.ts` |
| Raw data preserved | ✅ `raw_punch_logs` keeps original payload/timestamps | ingest |
| Outbound not in the ingest DB txn | ✅ delivery runs from the outbox poller, decoupled from ingest | outbox pattern |
| Backpressure | ✅ DB-backed buffer (no in-memory queue); bounded batch throttles dispatch; outbox growth now bounded by `outbox:prune` retention (REL-D) + pool `queueLimit` (DB-4) | see §5 |
| Multi-instance exclusivity | ⚠️ no row-locking (`FOR UPDATE SKIP LOCKED`); two pollers can double-send (tolerated — at-least-once + receiver idempotency) | see §5 |

## 4. Change this phase (Phase 3) — silent-data-loss fix
**Problem:** `getSubscribers()` previously wrapped its query in `try { … } catch { return []; }`. A *transient* failure (DB blip, connection reset) therefore looked identical to "no subscribers registered", and the caller marks a zero-subscriber event as **PUBLISHED**. Net effect: a transient error could silently finalize an event as delivered when it was never sent — unrecoverable loss.

**Fix (backward-compatible):**
- `getSubscribers()` no longer swallows errors — a failed lookup **propagates**.
- `processBatch()` wraps each event in a `try/catch`; on any processing error the row is **left untouched (PENDING)** and logged, so the next poll retries it. It is never finalized on error.
- Malformed per-subscription `filter_rules` JSON is parsed defensively (`parseFilterRules` → match-all + warn) so one bad ruleset can't throw the whole lookup.
- `processBatch()` now also returns an `errored` count.

**Tests:** `packages/integration/src/__tests__/outbox-routing.spec.ts` — new case *"leaves the event PENDING when the subscriber lookup fails (no silent publish)"* asserts no `UPDATE outbox_events` is issued and `errored === 1`. Suite: 22/22 pass; typecheck + lint clean; integration dist rebuilt.

## 5. Known limitations / recommendations (not yet implemented — need approval)
- ~~**REL-A (P2) Multi-instance double-dispatch**~~ **FIXED (2026-12-09, ADR 010).** The poller now uses an atomic **row-claim + reaper** (migration 029 adds `claim_token`/`claimed_at`): each cycle reaps stale claims, atomically marks a batch `CLAIMED` with a unique token, and selects only its own rows — so concurrent k8s replicas can't double-send. Finalize/retry/error all clear the claim; a crashed instance's claims are reaped back to `PENDING` after a visibility timeout (default 120 s). Delivery is still at-least-once.
- ~~**REL-B (P2) Ingestion rate limiting / body caps per route**~~ **ADDRESSED.** Both named controls are in place: the global **25 MB body limit** (`main.ts` Fastify `bodyLimit`) and a **per-IP rate limit on the unauthenticated push endpoint** (`POST /punches/push/hikvision/:token` — per-terminal token URL since migration 035; the old shared URL returns 410 — 240/min, SEC-7). A finer per-*device* throttle is unnecessary given the per-IP cap (a device pushes from one source IP) and is not added.
- ~~**REL-C (P3) Poison-pill backoff**~~ **FIXED (2026-12-10).** The normal webhook-failure path already caps at the per-integration `retryLimit` → `FAILED` + DLQ. The gap was the **infrastructure-error `catch` path** (unparseable payload, persistent subscriber-lookup failure), which left the row `PENDING` forever. The dispatcher now counts these in a dedicated **`dispatch_error_count`** column (migration 030) and, after `maxDispatchErrors` (default 20), moves the event to `FAILED` + emits a DLQ record (`reason: DISPATCH_ERROR_CAP_EXCEEDED`) instead of hot-looping. This is independent of `attempt_count` (which drives the webhook retry number). Still never finalizes a transient error as PUBLISHED.
- ~~**REL-D (P3) Outbox growth**~~ **FIXED (2026-12-10).** Added **`pnpm outbox:prune <retentionDays>`** (`packages/database/src/outbox-maintenance.ts` → `prunePublishedOutbox`): batched deletion of **only `PUBLISHED`** rows older than the retention window (never PENDING/CLAIMED/FAILED), backed by the new `idx_outbox_status_published (status, published_at)` index (migration 030). DESTRUCTIVE + opt-in (requires an explicit window; never auto-runs) — **schedule it** (cron / k8s CronJob) like `partitions:ensure`. `delivery_attempts` retention is intentionally left to the recovery/audit policy (it is the delivery history the Recovery feature reads).

## 6. How to exercise
`pnpm --filter @attendance/integration test`; load/chaos via `packages/simulator` + `packages/qa-engine` (`pnpm test:chaos`); process one batch manually with `pnpm outbox:process-once`.
