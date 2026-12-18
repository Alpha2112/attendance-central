# Docker & DevOps Review (Phase 5)

Complements the canonical [`docs/DEPLOYMENT.md`](../DEPLOYMENT.md), [`docs/BACKUP_RESTORE.md`](../BACKUP_RESTORE.md), [`docs/SRE_RUNBOOK.md`](../SRE_RUNBOOK.md) — this records the Phase 5 findings + changes without duplicating them. No deploy, no image publish, no live-env change was performed.

## 1. What's solid (verified)
- **Dockerfiles** (`apps/api`, `apps/dashboard`): multi-stage, `node:22-alpine` (minimal), `ENV NODE_ENV=production`, **non-root `USER node`**, Next.js standalone output. Build install is `--frozen-lockfile`.
- **docker-compose** (infra): mysql/redis/kafka/kafka-ui/suprema-gateway have **healthchecks** + `restart: unless-stopped` + named volumes.
- **k8s** (`deploy/k8s/api-deployment.yaml`): `securityContext runAsNonRoot: true` / `runAsUser: 1000` / `fsGroup: 1000`, CPU+memory **requests and limits**, **liveness + readiness probes**, `terminationGracePeriodSeconds: 30`, `imagePullPolicy: IfNotPresent`, DB/Redis passwords via **`secretKeyRef`** (not plaintext).

## 2. Changes made this phase (safe, non-deploying)
| Change | File | Why |
|---|---|---|
| Added **`.dockerignore`** | `/.dockerignore` | Shrinks build context; keeps `.env`, `node_modules`, `vendor`, `.git`, docs out of the daemon/image (defense-in-depth for secrets). |
| Added **HEALTHCHECK** (node-based, no curl/wget) | `apps/api/Dockerfile`, `apps/dashboard/Dockerfile` | Container-level liveness; `<400` = healthy (tolerates auth redirect). API hits `/health/live`. |
| Added CI **`docker-build`** job (build-only, no push) | `.github/workflows/ci.yml` | Catches Dockerfile regressions in CI. |
| Added CI **`security`** job + **Dependabot** | `.github/workflows/ci.yml`, `.github/dependabot.yml` | Dependency-vuln scanning (SEC-6). |
| **Fixed k8s probe paths** `…/health/liveness`→`/live`, `…/readiness`→`/ready` | `deploy/k8s/api-deployment.yaml` | The controller serves `/health/live` + `/health/ready` (not `/liveness`/`/readiness`). The old paths **404 → the deployment would never become Ready** and liveness would restart-loop. |
| **Added `JWT_SECRET` + `WEBHOOK_SIGNING_MASTER_KEY`** via `secretKeyRef` | `deploy/k8s/api-deployment.yaml` | Phase 2 made these **fail closed in production**; they were not sourced, so the pod would refuse to start. Now pulled from the `attendance-secrets` Secret. |
| **Added DB maintenance workloads** (migrate Job + 2 CronJobs) | `deploy/k8s/maintenance.yaml` | `attendance-migrate` (one-shot `pnpm migrate:up`, run per deploy), `attendance-partition-maint` (monthly `partitions:ensure`, DB-3), `attendance-outbox-prune` (daily `outbox:prune 30`, REL-D). All reuse the API image + ConfigMap + `DB_PASSWORD` secret, `runAsNonRoot`. Apply per env; tune the prune window + schedules to policy. |

## 3. Findings & recommendations (not yet implemented)
| ID | Finding | Priority | Recommendation |
|---|---|---|---|
| **INF-1** | **k8s runs `replicas: 3`, and each API pod runs the outbox dispatcher** → 3 concurrent pollers → duplicate webhook deliveries (REL-A is **live**, not theoretical). Tolerated by at-least-once + receiver idempotency, but wasteful. | **P2 (elevated)** | Before relying on 3 replicas for dispatch, adopt ADR 010 (atomic claim+reaper, or a Redis single-leader lease). Until then, accept duplicate deliveries. |
| **INF-2** | No **image vulnerability scanning** in CI (only `pnpm audit`). | P2 | Add Trivy (or Grype) on the built images as advisory → gate. |
| **INF-3** | `JWT_SECRET`/`WEBHOOK_SIGNING_MASTER_KEY` must live in the **Secret**, never the ConfigMap (`envFrom: configMapRef: attendance-config`). | P2 | Operational check: ensure `attendance-config` ConfigMap holds no secrets; all secrets in `attendance-secrets`. Document in the deploy runbook. |
| **INF-4** | App images are **not built/scanned on a release tag**; CI builds for verification only. | P3 | Add a tagged release workflow that builds, scans, signs, and pushes to `ghcr.io` (needs approval before any publish). |
| **INF-5** | Confirm CI `docker-build` succeeds with the new `.dockerignore` + HEALTHCHECK (not runnable locally here — no Docker). | P3 | First CI run on these files is the verification. |

## 4. Not done (needs explicit approval)
No deploy, no image push, no change to live environments or to the `ghcr.io/techive/*` image tags. A release/publish pipeline (INF-4) and making the dependency/image scans **blocking gates** are follow-ups requiring sign-off.
