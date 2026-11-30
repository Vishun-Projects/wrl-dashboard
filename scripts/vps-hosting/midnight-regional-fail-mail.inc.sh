# Sourced by nightly-ytd-calls-export.sh, midnight-crm-delta-mail.sh,
# and midnight-crm-delta-mail-fallback.sh.
# Light ops alert only — no Excel / regional workbook (that OOMed on 8GB).

_midnight_status_recipients() {
  local to="${NIGHTLY_YTD_EXPORT_TO:-${MIDNIGHT_CRM_DELTA_TO:-vishunvishwakarma90211@gmail.com}}"
  case ",${to}," in
    *,vishnu.vishwakarma@westernequipments.com,*) ;;
    *) to="${to},vishnu.vishwakarma@westernequipments.com" ;;
  esac
  printf '%s' "$to"
}

_midnight_status_send() {
  local subject=$1
  local body=$2
  local to
  to="$(_midnight_status_recipients)"
  if [[ ! -f "${SCRIPT_DIR}/send-vps-ops-alert.ts" ]]; then
    echo "WARN: send-vps-ops-alert.ts missing — ${subject}" >&2
    return 1
  fi
  if [[ -f "${INSTALL_ROOT}/shared/.env.mis-email" ]]; then
    set -a
    # shellcheck disable=SC1091
    source <(sed 's/\r$//' "${INSTALL_ROOT}/shared/.env.mis-email")
    set +a
  fi
  local code="$INSTALL_ROOT"
  if [[ -e "${INSTALL_ROOT}/current/package.json" ]]; then
    code="${INSTALL_ROOT}/current"
  fi
  (
    cd "$code"
    export VPS_OPS_ALERT_TO="$to"
    export VPS_OPS_ALERT_SUBJECT="$subject"
    export VPS_OPS_ALERT_BODY="$body"
    npx tsx "${SCRIPT_DIR}/send-vps-ops-alert.ts"
  )
}

# SUCCESS: verify marker present — morning inbox scan: SUCCESS/FAILED first word.
send_midnight_verify_ok_mail() {
  local as_of="${AS_OF:-${MIDNIGHT_SYNC_AS_OF:-unknown}}"
  local verify_ok="${INSTALL_ROOT}/shared/logs/midnight-crm-verify-ok-${as_of}"
  local verify_line=""
  local log="${INSTALL_ROOT}/shared/logs/nightly-ytd-export-cron.log"
  if [[ -f "$log" ]]; then
    verify_line="$(grep -F '[midnight-verify]' "$log" | tail -1 || true)"
  fi
  local subject="SUCCESS: Midnight verify OK — ${as_of}"
  local body="SUCCESS — midnight portal sync verify marker is present.

AS_OF: ${as_of}
Time: $(TZ=Asia/Kolkata date -Iseconds)
Verify marker: ${verify_ok}

09:30 company MIS can run (verify gate passed).
No regional Excel — status mail only.
"
  if [[ -n "$verify_line" ]]; then
    body+="Last verify: ${verify_line}
"
  fi
  body+="Log: ${log}
Portal: https://wrl-dashboard.vercel.app/admin/sync"
  _midnight_status_send "$subject" "$body"
}

# FAILED subject: "FAILED: Midnight verify — {asOf}".
send_midnight_regional_fail_mail() {
  local reason=$1
  local as_of="${AS_OF:-unknown}"
  local marker="${INSTALL_ROOT}/shared/logs/midnight-regional-fail-mailed-${as_of}"
  if [[ -f "$marker" ]]; then
    echo "→ FAIL mail already sent for AS_OF=${as_of}"
    FAIL_ALERTED=1
    return 0
  fi
  local verify_line=""
  local log="${INSTALL_ROOT}/shared/logs/nightly-ytd-export-cron.log"
  if [[ -f "$log" ]]; then
    verify_line="$(grep -F '[midnight-verify]' "$log" | tail -1 || true)"
  fi
  local verify_ok="${INSTALL_ROOT}/shared/logs/midnight-crm-verify-ok-${as_of}"
  local morning_note="Morning 09:30 company MIS will stay blocked (no verify marker)."
  if [[ -f "$verify_ok" ]]; then
    morning_note="Verify marker EXISTS (${verify_ok}) — 09:30 company MIS is NOT blocked. Status mail failed for another reason."
  fi
  local subject="FAILED: Midnight verify — ${as_of}"
  local body="FAILED — midnight verify marker missing or job did not finish.

AS_OF: ${as_of}
Time: $(TZ=Asia/Kolkata date -Iseconds)
Reason: ${reason}

${morning_note}
"
  if [[ -n "$verify_line" ]]; then
    body+="Last verify: ${verify_line}
"
  fi
  body+="Log: ${log}
Portal: https://wrl-dashboard.vercel.app/admin/sync

Fix: run catch-up/verify on Sync UI; marker path midnight-crm-verify-ok-${as_of}."
  if _midnight_status_send "$subject" "$body"; then
    mkdir -p "$(dirname "$marker")"
    echo "${as_of}" >"$marker"
    FAIL_ALERTED=1
  else
    echo "WARN: midnight FAIL mail send failed" >&2
  fi
}
