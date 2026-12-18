# Production Deployment & Infrastructure Guide

## Overview

This document describes how to deploy the **Enterprise Attendance Integration Platform** across development, staging, and production environments using Docker Compose and Kubernetes.

---

## 1. Local Development Deployment (Docker Compose)

### A. Start Core Infrastructure (MySQL, Redis, Kafka, Kafka UI)

```powershell
pnpm run docker:up
```

### B. Start Monitoring Stack (Prometheus + Grafana)

```powershell
docker compose -f docker-compose.monitoring.yml up -d
```

- **Prometheus**: [http://localhost:9090](http://localhost:9090)
- **Grafana**: [http://localhost:3002](http://localhost:3002) (User: `admin` / `admin_password`)
- **Kafka UI**: [http://localhost:8080](http://localhost:8080)
- **Dashboard UI**: [http://localhost:3001](http://localhost:3001)
- **API Gateway**: [http://localhost:4000/docs](http://localhost:4000/docs)

---

## 2. Production Kubernetes Deployment

### Step 1: Create Namespace & Secrets

```bash
kubectl apply -f deploy/k8s/namespace.yaml
kubectl apply -f deploy/k8s/configmap.yaml

# Create production secrets
kubectl create secret generic attendance-secrets \
  --namespace=attendance-platform \
  --from-literal=DB_PASSWORD="your-strong-db-password" \
  --from-literal=REDIS_PASSWORD="your-strong-redis-password" \
  --from-literal=JWT_SECRET="your-256bit-jwt-secret-key" \
  --from-literal=DEVICE_CREDENTIALS_KEY="$(openssl rand -base64 48)"
```

> `DEVICE_CREDENTIALS_KEY` encrypts terminal passwords at rest. Keep it stable —
> rotating it makes stored terminal passwords unreadable until re-entered. After
> first setting it on an existing install, run
> `pnpm --filter @attendance/api devices:encrypt-credentials` once.

### Step 2: Apply Deployments, Services, and HPA

```bash
kubectl apply -f deploy/k8s/api-deployment.yaml
```

### Step 3: Verify Pod Health & Probes

```bash
kubectl get pods -n attendance-platform
kubectl get hpa -n attendance-platform
```

---

## 3. Zero-Downtime Rolling Update Strategy

The Kubernetes deployments use `strategy: RollingUpdate` with `maxSurge: 1` and `maxUnavailable: 0`.

When upgrading images:

```bash
kubectl set image deployment/attendance-api api=ghcr.io/techive/attendance-api:1.1.0 -n attendance-platform
kubectl rollout status deployment/attendance-api -n attendance-platform
```

Pods handle `SIGTERM` gracefully, draining in-flight biometric syncs and database transactions before shutting down.

### Schema version guard (run migrations BEFORE rolling out)

Migrations never run on startup. Run `pnpm migrate:up` against the target database before (or as a pre-deploy job of) every rollout. Each build knows the newest migration it needs (`LATEST_SCHEMA_MIGRATION` in `packages/database/src/schema-version.ts`; a unit test forces it to match the last file in `src/migrations`). If the database is behind:

- `GET /health/ready` returns **503** with `dependencies.schema.status = "down"` and the missing migration name, so new pods never receive traffic (the Alerts page also lists it);
- the in-process outbox dispatcher **holds** delivery (nothing claimed; events stay `PENDING`) and re-checks every 30 s, resuming automatically once the migration lands;
- the integration CLI exits `1` without doing anything.

Liveness (`/health/live`) is unaffected, so pods are not restart-looped while waiting for the migration.
