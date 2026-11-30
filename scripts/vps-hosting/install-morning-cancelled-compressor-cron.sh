#!/usr/bin/env bash
# Install 08:00 IST daily cron for cancelled + compressor barcodes sync.
#   npm run sync-worker:install-morning-cancelled-compressor-cron:vps
#   bash scripts/vps-hosting/install-morning-cancelled-compressor-cron.sh --local
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ENV_FILE="${ROOT}/.env.vps-setup"
INSTALL_ROOT="${MIS_EMAIL_INSTALL_ROOT:-/opt/wrl/database/fast-close-app}"
SCRIPT_NAME="morning-cancelled-compressor-sync.sh"
CRON_EXPR="0 8 * * *"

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
  echo "==> Installed morning cancelled+compressor sync cron (08:00 IST) at ${root}"
  crontab -l | grep -E "CRON_TZ|${SCRIPT_NAME}" || true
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

ssh "$VPS_HOST" "mkdir -p '${INSTALL_ROOT}/scripts/vps-hosting' '${INSTALL_ROOT}/logs' '${INSTALL_ROOT}/shared/logs'"
scp \
  "${ROOT}/scripts/vps-hosting/${SCRIPT_NAME}" \
  "${ROOT}/scripts/vps-hosting/vps-cron-gate.sh" \
  "${ROOT}/scripts/vps-hosting/install-morning-cancelled-compressor-cron.sh" \
  "${VPS_HOST}:${INSTALL_ROOT}/scripts/vps-hosting/"

# Prefer release tree (current/) when present
ssh "$VPS_HOST" "INSTALL_ROOT='${INSTALL_ROOT}' bash -s" <<'REMOTE'
set -euo pipefail
root="${INSTALL_ROOT:-/opt/wrl/database/fast-close-app}"
script_name="morning-cancelled-compressor-sync.sh"
if [[ -e "${root}/current/package.json" ]]; then
  code="${root}/current"
  log_dir="${root}/shared/logs"
  mkdir -p "${code}/scripts/vps-hosting"
  cp -f "${root}/scripts/vps-hosting/${script_name}" "${code}/scripts/vps-hosting/${script_name}"
  cp -f "${root}/scripts/vps-hosting/vps-cron-gate.sh" "${code}/scripts/vps-hosting/vps-cron-gate.sh" 2>/dev/null || true
else
  code="${root}"
  log_dir="${root}/logs"
fi
mkdir -p "${log_dir}"
chmod +x "${code}/scripts/vps-hosting/${script_name}"
line="0 8 * * * ${code}/scripts/vps-hosting/${script_name} >> ${log_dir}/morning-cancelled-compressor-sync.log 2>&1"
{
  crontab -l 2>/dev/null | grep -v "${script_name}" | grep -v '^CRON_TZ=' || true
  echo "CRON_TZ=Asia/Kolkata"
  echo "$line"
} | crontab -
echo "==> Installed morning cancelled+compressor sync cron (08:00 IST) at ${root}"
crontab -l | grep -E "CRON_TZ|${script_name}" || true
REMOTE
