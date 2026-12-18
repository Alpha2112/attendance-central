#!/usr/bin/env bash
#
# Database maintenance wrapper for a bare-metal / VM host where the repo + pnpm are
# installed (no Kubernetes). `cron` runs with an empty environment, so this script
# sets PATH, cd's into the repo, loads the DB env file, and runs the pnpm script you
# pass it.
#
# Setup (once):
#   1. Edit REPO_DIR below to point at the deployed repo.
#   2. Create an env file (chmod 600) with NODE_ENV, DB_HOST, DB_PORT, DB_USERNAME,
#      DB_PASSWORD, DB_DATABASE — see deploy/maintenance/db.env.example.
#   3. chmod +x this script.
#
# Usage:
#   db-maint.sh migrate:up
#   db-maint.sh partitions:ensure 3
#   db-maint.sh outbox:prune 30
#
# Crontab (crontab -e):
#   0 2 1 * *  /opt/attendance/db-maint.sh partitions:ensure 3 >> /var/log/attendance/partitions.log 2>&1
#   0 3 * * *  /opt/attendance/db-maint.sh outbox:prune 30     >> /var/log/attendance/outbox-prune.log 2>&1
set -euo pipefail

REPO_DIR="${ATTENDANCE_REPO_DIR:-/opt/attendance/logs-data-collecter}"
ENV_FILE="${ATTENDANCE_DB_ENV:-/opt/attendance/db.env}"

# cron has no PATH — point at your node/pnpm install.
export PATH="/usr/local/bin:/usr/bin:/bin:${PNPM_HOME:-$HOME/.local/share/pnpm}:$PATH"

if [[ $# -lt 1 ]]; then
  echo "usage: $0 <pnpm-script> [args]   e.g. $0 outbox:prune 30" >&2
  exit 2
fi

cd "$REPO_DIR"

if [[ -f "$ENV_FILE" ]]; then
  set -a            # export everything sourced
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
else
  echo "WARN: env file not found at $ENV_FILE — relying on the ambient environment." >&2
fi

echo "[$(date -u +%FT%TZ)] running: pnpm $*"
exec pnpm "$@"
