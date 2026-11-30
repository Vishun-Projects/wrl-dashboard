#!/usr/bin/env bash
# Install 08:00 IST daily morning sync (TE/Athena/ARCP/mirror/defective/cancelled/barcodes)
# and stop+disable the every-3-min fast-close-sync-worker daemon.
#   npm run sync-worker:install-morning-cancelled-compressor-cron:vps
#   bash scripts/vps-hosting/install-morning-cancelled-compressor-cron.sh --local
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ENV_FILE="${ROOT}/.env.vps-setup"
INSTALL_ROOT="${MIS_EMAIL_INSTALL_ROOT:-/opt/wrl/database/fast-close-app}"
SCRIPT_NAME="morning-cancelled-compressor-sync.sh"
CRON_EXPR="0 8 * * *"
SERVICE_NAME="fast-close-sync-worker"

stop_three_min_daemon() {
  if command -v systemctl >/dev/null 2>&1; then
    systemctl disable --now "${SERVICE_NAME}" 2>/dev/null || true
    echo "==> Stopped+disabled ${SERVICE_NAME} (3-min loop retired)"
    systemctl is-active "${SERVICE_NAME}" 2>/dev/null || true
    systemctl is-enabled "${SERVICE_NAME}" 2>/dev/null || true
  fi
}

ensure_daemon_loop_flag() {
  local envf="$1"
  [[ -f "$envf" ]] || return 0
  if grep -q '^SYNC_DAEMON_LOOP_ENABLED=' "$envf" 2>/dev/null; then
    sed -i 's/^SYNC_DAEMON_LOOP_ENABLED=.*/SYNC_DAEMON_LOOP_ENABLED=false/' "$envf"
  else
    printf '\n# Daytime 3-min loop off — morning cron only\nSYNC_DAEMON_LOOP_ENABLED=false\n' >>"$envf"
  fi
  echo "==> SYNC_DAEMON_LOOP_ENABLED=false in ${envf}"
}

rewrite_crontab() {
  local root="${1}"
  local code="${root}"
  local log_dir="${root}/logs"
  if [[ -e "${root}/current/scripts/vps-hosting/${SCRIPT_NAME}" ]]; then
    code="${root}/current"
    log_dir="${root}/shared/logs"
  fi
  mkdir -p "${log_dir}"
  chmod +x "${code}/scripts/vps-hosting/${SCRIPT_NAME}" 2>/dev/null || true
  local line="${CRON_EXPR} ${code}/scripts/vps-hosting/${SCRIPT_NAME} >> ${log_dir}/morning-cancelled-compressor-sync.log 2>&1"
  {
    crontab -l 2>/dev/null | grep -v "${SCRIPT_NAME}" | grep -v '^CRON_TZ=' || true
    echo "CRON_TZ=Asia/Kolkata"
    echo "$line"
  } | crontab -
  echo "==> Installed morning sync cron (08:00 IST — TE/Athena/ARCP/mirror/…) at ${root}"
  crontab -l | grep -E "CRON_TZ|${SCRIPT_NAME}" || true
  stop_three_min_daemon
  ensure_daemon_loop_flag "${root}/shared/.env.sync-worker"
  ensure_daemon_loop_flag "${code}/.env.sync-worker"
}

if [[ "${1:-}" == "--local" ]]; then
  rewrite_crontab "${MIS_EMAIL_INSTALL_ROOT:-$ROOT}"
  exit 0
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing ${ENV_FILE}" >&2
  exit 1
fi
# shellcheck disable=SC1090
source "$ENV_FILE"
VPS_HOST="${VPS_HOST:?Set VPS_HOST in .env.vps-setup}"

ssh "$VPS_HOST" "mkdir -p '${INSTALL_ROOT}/scripts/vps-hosting' '${INSTALL_ROOT}/logs' '${INSTALL_ROOT}/shared/logs' '${INSTALL_ROOT}/tmp-morning-sync'"
scp \
  "${ROOT}/scripts/vps-hosting/${SCRIPT_NAME}" \
  "${ROOT}/scripts/vps-hosting/vps-cron-gate.sh" \
  "${ROOT}/scripts/vps-hosting/install-morning-cancelled-compressor-cron.sh" \
  "${ROOT}/scripts/vps-hosting/sync-worker-health-watchdog.sh" \
  "${VPS_HOST}:${INSTALL_ROOT}/scripts/vps-hosting/"
scp \
  "${ROOT}/src/lib/read-model/cli.ts" \
  "${ROOT}/src/lib/vps-cron/catalog.ts" \
  "${VPS_HOST}:${INSTALL_ROOT}/tmp-morning-sync/"

# Prefer release tree (current/) when present
ssh "$VPS_HOST" "INSTALL_ROOT='${INSTALL_ROOT}' bash -s" <<'REMOTE'
set -euo pipefail
root="${INSTALL_ROOT:-/opt/wrl/database/fast-close-app}"
script_name="morning-cancelled-compressor-sync.sh"
if [[ -e "${root}/current/package.json" ]]; then
  code="${root}/current"
  log_dir="${root}/shared/logs"
  mkdir -p "${code}/scripts/vps-hosting" "${code}/src/lib/read-model" "${code}/src/lib/vps-cron"
  cp -f "${root}/scripts/vps-hosting/${script_name}" "${code}/scripts/vps-hosting/${script_name}"
  cp -f "${root}/scripts/vps-hosting/vps-cron-gate.sh" "${code}/scripts/vps-hosting/vps-cron-gate.sh" 2>/dev/null || true
  cp -f "${root}/scripts/vps-hosting/sync-worker-health-watchdog.sh" "${code}/scripts/vps-hosting/sync-worker-health-watchdog.sh" 2>/dev/null || true
  cp -f "${root}/tmp-morning-sync/cli.ts" "${code}/src/lib/read-model/cli.ts"
  cp -f "${root}/tmp-morning-sync/catalog.ts" "${code}/src/lib/vps-cron/catalog.ts"
else
  code="${root}"
  log_dir="${root}/logs"
  mkdir -p "${code}/src/lib/read-model" "${code}/src/lib/vps-cron"
  cp -f "${root}/tmp-morning-sync/cli.ts" "${code}/src/lib/read-model/cli.ts"
  cp -f "${root}/tmp-morning-sync/catalog.ts" "${code}/src/lib/vps-cron/catalog.ts"
fi
rm -rf "${root}/tmp-morning-sync"
mkdir -p "${log_dir}"
chmod +x "${code}/scripts/vps-hosting/${script_name}"
chmod +x "${code}/scripts/vps-hosting/sync-worker-health-watchdog.sh" 2>/dev/null || true
line="0 8 * * * ${code}/scripts/vps-hosting/${script_name} >> ${log_dir}/morning-cancelled-compressor-sync.log 2>&1"
{
  crontab -l 2>/dev/null | grep -v "${script_name}" | grep -v '^CRON_TZ=' || true
  echo "CRON_TZ=Asia/Kolkata"
  echo "$line"
} | crontab -
echo "==> Installed morning sync cron (08:00 IST — TE/Athena/ARCP/mirror/…) at ${root}"
crontab -l | grep -E "CRON_TZ|${script_name}" || true
systemctl disable --now fast-close-sync-worker 2>/dev/null || true
echo "==> Stopped+disabled fast-close-sync-worker (3-min loop retired)"
systemctl is-active fast-close-sync-worker 2>/dev/null || true
systemctl is-enabled fast-close-sync-worker 2>/dev/null || true
for envf in "${root}/shared/.env.sync-worker" "${code}/.env.sync-worker"; do
  if [[ -f "$envf" ]]; then
    if grep -q '^SYNC_DAEMON_LOOP_ENABLED=' "$envf" 2>/dev/null; then
      sed -i 's/^SYNC_DAEMON_LOOP_ENABLED=.*/SYNC_DAEMON_LOOP_ENABLED=false/' "$envf"
    else
      printf '\n# Daytime 3-min loop off — morning cron only\nSYNC_DAEMON_LOOP_ENABLED=false\n' >>"$envf"
    fi
    echo "==> SYNC_DAEMON_LOOP_ENABLED=false in $envf"
  fi
done
REMOTE
