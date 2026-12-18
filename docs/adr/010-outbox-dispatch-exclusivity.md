# ADR 010 — Multi-Instance Outbox Dispatch Exclusivity

## Status

**Accepted + Implemented (2026-12-09)** — Option 3 (atomic row-claim + reaper) shipped, because k8s already runs the dispatcher at `replicas: 3` (so REL-A is live, not hypothetical). See **Implementation** below. Originally raised Proposed by the Phase 3 reliability review.

## Context

`OutboxDispatcher.processBatch()` (`packages/integration/src/outbox/outbox.dispatcher.ts`) selects pending work with:

```sql
SELECT ... FROM outbox_events
WHERE status = 'PENDING' AND available_at <= NOW(6)
ORDER BY available_at ASC, id ASC
LIMIT ?;
```

…then dispatches and updates each row's status. There is **no row-level claim or lock**. Within a single process the poll loop is serial (a batch finishes before the next is scheduled), so no self-overlap. But the API is deployable as **multiple replicas** (`deploy/k8s/api-deployment.yaml`), and the dispatcher runs inside the API process (`apps/api/src/modules/integrations/webhook-dispatcher.runner.ts`). With ≥2 replicas, two pollers can select the **same** `PENDING` rows in the same window and both dispatch them.

Consequences today:
- **Duplicate deliveries** to receivers. This is **tolerated**: delivery is explicitly **at-least-once**, every POST carries `X-Attendance-Event-Id`, and receivers dedupe on it (ADR 005; `docs/engineering/LOG_PIPELINE.md`). No data loss, no corruption.
- **Wasted work** and extra `delivery_attempts` rows / receiver load.

So this is an **efficiency + cleanliness** issue, not a correctness/data-loss issue. It becomes material only when horizontally scaling the dispatcher.

## Options

1. **Do nothing (status quo).** Rely on at-least-once + receiver idempotency. Zero code; duplicates possible under multi-replica. Acceptable while a single dispatcher instance runs.
2. **Leader-only dispatch.** Run the outbox poller on a single elected instance (e.g. a Redis lock/lease the runner acquires; only the holder polls). Minimal schema impact; simple; but a single dispatcher caps throughput and adds a failover gap on leader loss.
3. **Atomic row-claim (recommended for scale).** Add `claim_token` + `claimed_at` columns. Each cycle:
   ```sql
   UPDATE outbox_events SET status='CLAIMED', claim_token=?, claimed_at=NOW(6)
   WHERE status='PENDING' AND available_at<=NOW(6)
   ORDER BY available_at ASC, id ASC LIMIT ?;
   SELECT ... WHERE claim_token=?;      -- process only rows this instance claimed
   ```
   Process **outside** any DB transaction (HTTP calls must not hold locks), then finalize to PUBLISHED/FAILED/retry. Requires a **reaper**: periodically reset `status='CLAIMED'` rows whose `claimed_at` is older than a visibility timeout back to `PENDING`, so a crashed instance doesn't strand claims. Prevents duplicates across instances without long-held locks.
4. **`SELECT … FOR UPDATE SKIP LOCKED` in a transaction.** Rejected: processing includes outbound HTTP, so the row lock would be held for the whole delivery (long locks, pool exhaustion). Only viable if claim and dispatch are separated — which is Option 3.

## Decision (proposed)

Keep **Option 1** for now (correct under at-least-once). Adopt **Option 3 (atomic row-claim + reaper)** *only when* the dispatcher is actually scaled to >1 instance, implemented as a dedicated, tested change:
- Backward-compatible migration adding `claim_token VARCHAR(64) NULL`, `claimed_at DATETIME(6) NULL`, and an index on `(status, available_at)` (already present) + `(claim_token)`.
- A reaper query on a slower cadence with a configurable visibility timeout.
- Tests: two concurrent `processBatch` calls never dispatch the same event; a stale claim is reaped and re-dispatched.

As an interim low-cost guard, **Option 2 (single-leader via Redis lease)** may be used since Redis is already a dependency.

## Consequences

- No change to the delivery contract (still at-least-once; receivers still dedupe).
- Option 3 introduces a new row state (`CLAIMED`) and a reaper — additional moving parts that must be covered by tests and monitoring (alert on stuck `CLAIMED` rows).
- Until adopted, operators should run a **single** dispatcher instance (or accept duplicate deliveries) when scaling the API horizontally.

## Implementation (2026-12-09)
- **Migration 029** (`029_outbox_dispatch_claim.sql`): adds `outbox_events.claim_token VARCHAR(64) NULL` + `claimed_at DATETIME(6) NULL` + indexes `idx_outbox_claim_token` and `idx_outbox_status_claimed`. Backward-compatible (NULL for existing rows).
- **`OutboxDispatcher.processBatch`** now: (1) `reapStaleClaims()` returns `CLAIMED` rows older than the visibility timeout to `PENDING`; (2) an atomic `UPDATE … SET status='CLAIMED', claim_token=?, claimed_at=NOW(6) WHERE status='PENDING' AND available_at<=NOW(6) … LIMIT ?` claims a batch (InnoDB row-locks prevent two instances claiming the same row — no lock held across the HTTP delivery); (3) `SELECT … WHERE claim_token=?` fetches only this instance's rows. Finalize (PUBLISHED / retry→PENDING / FAILED) and the error path all **clear the claim**; a per-row processing error releases the claim immediately so it retries next poll (reaper is the backstop if that release also fails).
- **Visibility timeout** is constructor-configurable (`claimTimeoutMs`, default 120 000 ms).
- **Tests:** `outbox-routing.spec.ts` gained claim/reaper cases (reap→claim→select order, same token, claim cleared on publish, claim released on error) + the existing routing/silent-loss cases updated for the new query flow; `integration.spec.ts` outbox cases updated. Integration suite 24/24; typecheck + lint clean; dist rebuilt.
- Delivery contract unchanged (still at-least-once; receivers still dedupe on `X-Attendance-Event-Id`). New operational signal to monitor: rows stuck in `CLAIMED` (should be rare — indicates instances crashing mid-batch).

## References
ADR 005 (transactional outbox), ADR 006 (partitioning), `docs/engineering/LOG_PIPELINE.md` §5 REL-A, `docs/audit/PROJECT_AUDIT.md`.
