#!/usr/bin/env bash
# Once-daily 08:00 IST — all former 3-min daemon jobs (TE / Athena / ARCP / mirror / …).
# Calls hot sync stays midnight-only (midnight-calls-sync.sh).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_INSTALL_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
INSTALL_ROOT="${MIS_EMAIL_INSTALL_ROOT:-${SYNC_WORKER_INSTALL_ROOT:-$DEFAULT_INSTALL_ROOT}}"
INSTALL_ROOT="${INSTALL_ROOT%/current}"
CODE_ROOT="$INSTALL_ROOT"
if [[ -e "${INSTALL_ROOT}/current/package.json" ]]; then
  CODE_ROOT="${INSTALL_ROOT}/current"
fi
cd "$CODE_ROOT"

LOG_DIR="${INSTALL_ROOT}/logs"
if [[ -d "${INSTALL_ROOT}/shared" ]]; then
  LOG_DIR="${INSTALL_ROOT}/shared/logs"
fi
mkdir -p "$LOG_DIR"
LOCK_FILE="${LOG_DIR}/morning-cancelled-compressor-sync.lock"

HOME="${HOME:-/root}"
export HOME
PATH="/usr/local/bin:/usr/bin:/bin:${PATH:-}"
if [[ -d "${HOME}/.nvm/versions/node" ]]; then
  latest_node="$(ls -1 "${HOME}/.nvm/versions/node" 2>/dev/null | tail -1 || true)"
  if [[ -n "${latest_node}" && -d "${HOME}/.nvm/versions/node/${latest_node}/bin" ]]; then
    PATH="${HOME}/.nvm/versions/node/${latest_node}/bin:${PATH}"
  fi
fi
export PATH
export TZ="${TZ:-Asia/Kolkata}"
export NODE_ENV="${NODE_ENV:-production}"

load_env() {
  local f="$1"
  [[ -f "$f" ]] || return 1
  set -a
  # shellcheck disable=SC1090
  source <(sed 's/\r$//' "$f")
  set +a
  return 0
}

load_env "${CODE_ROOT}/.env.sync-worker" \
  || load_env "${INSTALL_ROOT}/shared/.env.sync-worker" \
  || load_env "${INSTALL_ROOT}/.env.sync-worker" \
  || load_env "${CODE_ROOT}/.env.local" \
  || true

echo "=== morning-sync $(TZ=Asia/Kolkata date -Iseconds) ==="

# shellcheck source=vps-cron-gate.sh
source "${SCRIPT_DIR}/vps-cron-gate.sh"
vps_cron_gate_allow morning_cancelled_compressor_sync || exit 0

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "SKIP — previous morning sync still running"
  exit 0
fi

failed=0
run_step() {
  local name="$1"
  shift
  echo "--- ${name} ---"
  if "$@"; then
    echo "OK ${name}"
  else
    echo "FAIL ${name} (exit $?)"
    failed=1
  fi
}

# Former 3-min daemon workload — once in the morning only.
run_step transaction-entry npm run sync-worker:transaction-entry-incremental
run_step athena-sync npm run sync-worker:athena-sync
run_step calls-mirror npm run sync-worker:calls-mirror-incremental
if [[ "${SYNC_ARCP_ENABLED:-}" == "true" ]]; then
  run_step arcp-incremental npm run sync-worker:arcp-incremental
  run_step arcp-rate-card npm run sync-worker:arcp-rate-card
fi
run_step defective-serials npm run sync-worker:defective-serials
run_step cancelled-register npm run sync-worker:cancelled-register-sync
run_step compressor-barcodes npm run sync-worker:compressor-barcodes

if [[ "$failed" -ne 0 ]]; then
  echo "=== morning-sync finished with failures ==="
  exit 1
fi
echo "=== morning-sync complete ==="
