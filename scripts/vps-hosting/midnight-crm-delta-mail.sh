#!/usr/bin/env bash
# Midnight verify SUCCESS mail — light ops alert only (no Excel / regional workbook).
# Invoked after verify OK (00:00 job) or 07:30 fallback when marker exists.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_INSTALL_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
INSTALL_ROOT="${MIS_EMAIL_INSTALL_ROOT:-$DEFAULT_INSTALL_ROOT}"
INSTALL_ROOT="${INSTALL_ROOT%/current}"
_LOG_ROOT="$INSTALL_ROOT"
CODE_ROOT="$INSTALL_ROOT"
if [[ -e "${INSTALL_ROOT}/current/package.json" ]]; then
  CODE_ROOT="${INSTALL_ROOT}/current"
fi
cd "$CODE_ROOT"
mkdir -p "${INSTALL_ROOT}/shared/logs" "${CODE_ROOT}/logs"

if [[ -f "${INSTALL_ROOT}/shared/.env.mis-email" ]]; then
  set -a
  # shellcheck disable=SC1091
  source <(sed 's/\r$//' "${INSTALL_ROOT}/shared/.env.mis-email")
  set +a
elif [[ -f "${CODE_ROOT}/.env.mis-email" ]]; then
  set -a
  # shellcheck disable=SC1091
  source <(sed 's/\r$//' "${CODE_ROOT}/.env.mis-email")
  set +a
else
  echo "FATAL: missing .env.mis-email" >&2
  exit 1
fi

export NODE_ENV=production
export TZ="${TZ:-Asia/Kolkata}"
TODAY="$(TZ=Asia/Kolkata date +%F)"
STAMP="$(TZ=Asia/Kolkata date -Iseconds)"

if [[ -z "${MIDNIGHT_SYNC_AS_OF:-}" ]]; then
  if TZ=Asia/Kolkata date -d yesterday +%Y-%m-%d >/dev/null 2>&1; then
    AS_OF="$(TZ=Asia/Kolkata date -d yesterday +%Y-%m-%d)"
  else
    AS_OF="$(TZ=Asia/Kolkata date -v-1d +%Y-%m-%d)"
  fi
else
  AS_OF="$MIDNIGHT_SYNC_AS_OF"
fi
export AS_OF
export MIDNIGHT_SYNC_AS_OF="$AS_OF"

MAIL_MARKER="${_LOG_ROOT}/shared/logs/midnight-crm-delta-mailed-${TODAY}"
MAIL_LOCK="${_LOG_ROOT}/shared/logs/midnight-crm-delta-mail.lock"
VERIFY_OK="${_LOG_ROOT}/shared/logs/midnight-crm-verify-ok-${AS_OF}"
mkdir -p "$(dirname "$MAIL_MARKER")"

if [[ -f "$MAIL_MARKER" && "${MIDNIGHT_MAIL_FORCE:-}" != "1" ]]; then
  echo "[${STAMP}] SKIP — verify SUCCESS mail already sent today"
  echo "=== midnight-crm-delta complete ==="
  exit 0
fi

# Don't send SUCCESS after a 07:30 FAILED for the same AS_OF (unless force heal).
_fail_marker="${_LOG_ROOT}/shared/logs/midnight-regional-fail-mailed-${AS_OF}"
if [[ -f "$_fail_marker" && "${MIDNIGHT_MAIL_FORCE:-}" != "1" ]]; then
  echo "[${STAMP}] SKIP — FAILED already mailed for AS_OF=${AS_OF}"
  echo "=== midnight-crm-delta complete ==="
  exit 0
fi

if [[ ! -f "$VERIFY_OK" && "${MIDNIGHT_MAIL_FORCE:-}" != "1" ]]; then
  echo "FATAL: verify marker missing (${VERIFY_OK}) — refuse SUCCESS" >&2
  exit 1
fi

exec 9>"$MAIL_LOCK"
if ! flock -n 9; then
  echo "[${STAMP}] SKIP — another midnight status mailer holds ${MAIL_LOCK}"
  exit 0
fi

echo "=== midnight-crm-delta mail $(TZ=Asia/Kolkata date -Iseconds) TZ=${TZ:-system} AS_OF=${AS_OF} (status only) ==="

# shellcheck source=vps-cron-gate.sh
source "${SCRIPT_DIR}/vps-cron-gate.sh"
vps_cron_gate_allow midnight_crm_delta_mail || exit 0

# shellcheck source=midnight-regional-fail-mail.inc.sh
source "${SCRIPT_DIR}/midnight-regional-fail-mail.inc.sh"
if ! send_midnight_verify_ok_mail; then
  echo "FATAL: midnight verify SUCCESS mail send failed" >&2
  exit 1
fi

touch "$MAIL_MARKER"
echo "=== midnight-crm-delta complete ==="
