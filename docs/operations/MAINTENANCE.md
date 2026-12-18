# Database Maintenance Runbook

> **Forget the commands?** Run **`pnpm db:help`** for the cheat sheet in your terminal.

Three recurring database tasks keep the sender healthy in production. This is the
single reference for **what they do, the recommended cadence, and how to run them in
every deployment style** (Kubernetes, Docker Compose, or a bare host).

| Task | Command | Recommended cadence | Finding |
|------|---------|---------------------|---------|
| **Apply schema migrations** | `pnpm migrate:up` | on every deploy/upgrade | forward-only, idempotent |
| **Ensure monthly partitions** | `pnpm partitions:ensure 3` | monthly (before month-end) | DB-3 |
| **Prune delivered outbox rows** | `pnpm outbox:prune 30` | daily | REL-D |

Chosen defaults: **3 months** of partition runway, **30-day** outbox retention. Tune
`outbox:prune`'s window to how far back you'd ever re-send an already-*delivered*
event (you normally only re-send failed ones, so 30–90 days is ample).

> Two guards apply in every environment:
> 1. **Fail-closed password** — with `NODE_ENV=production`, the CLI refuses to run if
>    `DB_PASSWORD` is still the dev default `attendance_pass`. Use a real secret.
> 2. **`outbox:prune` needs an explicit window** — `pnpm outbox:prune` with no number
>    errors out on purpose (prevents an accidental mass delete). Always pass the days.
>
> Safety: `outbox:prune` deletes **only `PUBLISHED`** rows (never PENDING/CLAIMED/
> FAILED), in batches. The delivery audit trail (`delivery_attempts`, read by the
> Recovery page) is separate and is **not** pruned.

---

## What each task does

- **`migrate:up`** — runs any migration SQL in `packages/database/src/migrations/` not
  yet recorded in `_schema_migrations`. Run it **before** starting the new app version
  so the schema matches the code. Idempotent: re-running does nothing if nothing is new.
  Check status without changing anything: `pnpm --filter @attendance/database migrate:status`.
- **`partitions:ensure N`** — the big log tables are RANGE-partitioned by month; this
  creates the current + next `N` months if missing (additive, idempotent). Without it,
  once the calendar passes the newest partition, all new rows fall into the `p_future`
  catch-all and partition pruning stops helping.
- **`outbox:prune D`** — deletes delivered (`PUBLISHED`) `outbox_events` older than `D`
  days so the table doesn't grow forever.

---

## Run it — by environment

### Kubernetes (recommended for prod) — `deploy/k8s/maintenance.yaml`
```bash
kubectl apply -f deploy/k8s/maintenance.yaml
```
- `attendance-migrate` (**Job**) runs `migrate:up` once when applied — re-apply (or bump
  the image tag) to re-run on each deploy.
- `attendance-partition-maint` (**CronJob**, `0 2 1 * *`) runs `partitions:ensure 3` monthly.
- `attendance-outbox-prune` (**CronJob**, `0 3 * * *`) runs `outbox:prune 30` daily.

Run one on demand:
```bash
kubectl create job --from=cronjob/attendance-outbox-prune outbox-prune-now -n attendance-platform
```
Change a setting: edit the `command:` arg (e.g. `outbox:prune 90`) and `kubectl apply` again.

### Docker Compose — `docker-compose.maintenance.yml` (overlay)
One-shot commands (set `DB_PASSWORD` in your shell/`.env` first):
```bash
export COMPOSE="docker compose -f docker-compose.yml -f docker-compose.maintenance.yml"
$COMPOSE run --rm maintenance pnpm migrate:up
$COMPOSE run --rm maintenance pnpm partitions:ensure 3
$COMPOSE run --rm maintenance pnpm outbox:prune 30
```
To schedule, let host `cron` call those `run --rm` lines (see the bare-host crontab below).

### Bare host (repo + pnpm installed) — `deploy/maintenance/db-maint.sh`
```bash
# one-time setup
cp deploy/maintenance/db.env.example /opt/attendance/db.env   # then edit + chmod 600
chmod +x deploy/maintenance/db-maint.sh
# point the script at your repo + env file via ATTENDANCE_REPO_DIR / ATTENDANCE_DB_ENV

# run on demand
/opt/attendance/db-maint.sh migrate:up
/opt/attendance/db-maint.sh outbox:prune 30
```
Crontab (`crontab -e`):
```cron
0 2 1 * *  /opt/attendance/db-maint.sh partitions:ensure 3 >> /var/log/attendance/partitions.log 2>&1
0 3 * * *  /opt/attendance/db-maint.sh outbox:prune 30     >> /var/log/attendance/outbox-prune.log 2>&1
```

### Local dev (what runs on your machine today)
The infra compose (`docker-compose.yml`) runs MySQL on host port **3307**; the app runs
via `pnpm`. Just run the scripts directly from the repo root — no scheduling needed in dev:
```bash
pnpm migrate:up
pnpm partitions:ensure 3
pnpm outbox:prune 30
```

---

## Deploy checklist (per environment)
1. Set a strong `DB_PASSWORD` (+ `JWT_SECRET`, `WEBHOOK_SIGNING_MASTER_KEY` for the app).
2. Run `migrate:up` **before** rolling out the new app version.
3. Ensure `partitions:ensure` and `outbox:prune` are scheduled (k8s CronJobs, or host cron).
4. Confirm the first scheduled runs succeeded (check the Job/pod logs or the cron log files).
