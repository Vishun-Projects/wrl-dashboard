#!/usr/bin/env bash
# Once-daily 08:00 IST — cancelled register + compressor barcodes (not in 3-min daemon).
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

echo "=== morning-cancelled-compressor-sync $(TZ=Asia/Kolkata date -Iseconds) ==="

# shellcheck source=vps-cron-gate.sh
source "${SCRIPT_DIR}/vps-cron-gate.sh"
vps_cron_gate_allow morning_cancelled_compressor_sync || exit 0

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "SKIP — previous morning cancelled/compressor sync still running"
  exit 0
fi

echo "--- cancelled-register ---"
npm run sync-worker:cancelled-register-sync
echo "--- compressor-barcodes ---"
npm run sync-worker:compressor-barcodes
echo "=== morning-cancelled-compressor-sync complete ==="
