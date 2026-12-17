# Database Design Review — logs data collecter (MySQL 8.4)

Phase 4 (DB/backend quality) review. Complements the canonical [`docs/DATABASE.md`](../DATABASE.md); this file records the review findings + recommendations. **No schema was changed in this review** — DB changes require their own approved, tested migration. Engine: **MySQL 8.4 via `mysql2`**, raw SQL, forward-only migrations in `packages/database/src/migrations/NNN_*.sql` tracked in `_schema_migrations`. There is no ORM and no PostgreSQL.

## 1. What's solid (verified)
- **Keys & integrity.** `attendance_logs` has an AUTO_INCREMENT `id` PK, `tenant_id`, and `UNIQUE KEY uq_attendance_fingerprint (event_fingerprint, event_date)` — the **DB-level idempotency/duplicate barrier** (001). `delivery_attempts` → `integrations` FK `ON DELETE CASCADE` (001).
- **Partitioning (ADR 006, implemented).** `attendance_logs`, `raw_punch_logs` (and audit) use `PARTITION BY RANGE (YEAR(event_date)*100 + MONTH(event_date))` — monthly partitions for high-volume log tables (001).
- **Hot-path indexes.** `outbox_events`: `idx_outbox_status_avail (status, available_at)` (drives the poller), `idx_outbox_created`. `delivery_attempts`: `idx_deliv_outbox (outbox_event_id)`, `idx_deliv_int_time (integration_id, created_at)`. `event_id` unique on `outbox_events`.
- **Pagination.** Punch history uses **keyset/cursor pagination** (`punches.service.ts`, controller documents it) — correct for large log tables per `AGENTS.md`; avoids deep-OFFSET scans.
- **Pooling.** `packages/database/src/pool.ts` uses `mysql.createPool` with `waitForConnections: true` and `connectionLimit = DB_CONNECTION_LIMIT` (default 20) + connect timeout.
- **Migrations.** Deterministic, forward-only, idempotent (`CREATE TABLE IF NOT EXISTS`, additive `ALTER`), tracked in `_schema_migrations`. Secrets are referenced, never stored plaintext (ADR 007).

## 2. Findings & recommendations (evidence-based; none implemented here)
| ID | Finding | Evidence | Priority | Recommendation |
|---|---|---|---|---|
| **DB-1** | ~~Recovery delivery list uses **OFFSET pagination**~~ **FIXED (2026-12-10)** | `recovery.service.ts` | DONE | Converted to **keyset pagination** on `latest_id` (= `MAX(id)` of the group — unique + monotonic with recency). `listDeliveries` accepts `cursorId`; the page query seeks `g.latest_id < ?` ordered `latest_id DESC` (no OFFSET), returns `nextCursor`; the full-filtered `total` count is unchanged. OFFSET kept as a fallback when no cursor is sent (backward-compatible). Dashboard "Load more" now pages by cursor. Verified live: page1→page2, 0 overlap. |
| **DB-2** | ~~Recovery "latest attempt per (integration, event)" grouping may not have an ideal covering index~~ **FIXED (2026-12-10)** | migration `030_outbox_delivery_hardening.sql` | DONE | Added composite index **`idx_deliv_latest (outbox_event_id, integration_id, id)`** — covers the `GROUP BY (outbox_event_id, integration_id)` + `MAX(id)` latest-attempt resolution and the per-event detail/redeliver lookups. (Column order leads with `outbox_event_id` because the detail/redeliver paths filter by it; serves the grouping equally.) Additive migration. |
| **DB-3** | ~~Partition maintenance not automated~~ **FIXED (2026-12-09)** | `packages/database/src/partitions.ts` + CLI. The 3 log tables (`raw_punch_logs`, `attendance_logs`, `device_status_logs`) only had months up to 2026-12 + `p_future`; from 2027-01 everything would fall into the catch-all. | DONE | **`pnpm partitions:ensure [monthsAhead=3]`** — additive, idempotent; reorganizes `p_future` to add the current + next N months. **Schedule it monthly** (cron / k8s CronJob) ahead of month end. Ran once → added 2027-01/02/03 across all 3 tables. Retention: **`pnpm partitions:drop <retentionMonths>`** is DESTRUCTIVE and opt-in only (drops whole months). |
| **DB-4** | ~~Pool `queueLimit` not set (unbounded queue)~~ **FIXED (2026-12-10)** | `pool.ts` + `database.schema.ts` | DONE | Pool now sets **`queueLimit = DB_QUEUE_LIMIT`** (new config, default **200**; `0` = unlimited). A saturated pool fails fast instead of queueing acquire requests unboundedly (memory growth + latency pile-up). Tunable per environment. |
| **DB-5** | Migrations are forward-only (no down) | `packages/database/src/cli.ts` runner | P3 (accepted) | Intentional; document the rollback story (restore-from-backup) in `docs/BACKUP_RESTORE.md` rather than add down-migrations. |

## 3. Status
DB-1/DB-2/DB-3/DB-4 are **implemented** (DB-1/DB-2/DB-4 on 2026-12-10 via migration `030` + code; DB-3 on 2026-12-09). DB-5 remains intentionally accepted (forward-only migrations; rollback = restore-from-backup). Every change went through the `database-engineer` path: new numbered, backward-compatible migrations (`029`, `030`), additive only, with tests — never an edit to an applied migration, never a destructive op.

## 4. How to verify DB changes (when approved)
`pnpm migrate:status` (inspect) → add `NNN_description.sql` → `pnpm --filter @attendance/database typecheck && test` → `pnpm migrate:up` only when asked. Validate index usage with `EXPLAIN` on representative row counts before/after.
