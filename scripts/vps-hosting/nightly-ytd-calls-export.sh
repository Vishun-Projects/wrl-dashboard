#!/usr/bin/env bash
# Midnight calls sync — 00:00 IST start, rolling last-7-days→yesterday
# (editedon + CRM vs hot fill), verify 3× vs CRM, mail at 07:30 IST
# (SUCCESS or FAILED). Hard deadline kills in-flight sync so FAILED always
# fires — never silent past 07:30.
#
# Cron: 0 0 * * * …/nightly-ytd-calls-export.sh >> …/nightly-ytd-export-cron.log
# Fallback: 30 7 * * * …/midnight-crm-delta-mail-fallback.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_INSTALL_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
INSTALL_ROOT="${MIS_EMAIL_INSTALL_ROOT:-$DEFAULT_INSTALL_ROOT}"
INSTALL_ROOT="${INSTALL_ROOT%/current}"
if [[ -e "${INSTALL_ROOT}/current/package.json" ]]; then
  cd "${INSTALL_ROOT}/current"
else
  cd "$INSTALL_ROOT"
fi

LOCK_FILE="${INSTALL_ROOT}/shared/logs/midnight-crm-delta.lock"
mkdir -p "${INSTALL_ROOT}/logs" "${INSTALL_ROOT}/shared/logs"

if [[ -f "$LOCK_FILE" ]]; then
  lock_pid=$(cat "$LOCK_FILE" 2>/dev/null || true)
  if [[ -n "$lock_pid" ]] && kill -0 "$lock_pid" 2>/dev/null; then
    echo "=== midnight-calls-sync skipped — already running (pid ${lock_pid}) ==="
    exit 0
  fi
  rm -f "$LOCK_FILE"
fi

echo $$ > "$LOCK_FILE"
FAIL_REASON=""
FAIL_ALERTED=0
# shellcheck source=midnight-regional-fail-mail.inc.sh
source "${SCRIPT_DIR}/midnight-regional-fail-mail.inc.sh"

on_exit() {
  local rc=$?
  rm -f "$LOCK_FILE"
  if [[ "$rc" -ne 0 && "$FAIL_ALERTED" != "1" ]]; then
    send_midnight_regional_fail_mail "${FAIL_REASON:-nightly-ytd-calls-export.sh exited ${rc}}"
  fi
}
trap on_exit EXIT

if [[ -f "${INSTALL_ROOT}/shared/.env.sync-worker" ]]; then
  set -a
  # shellcheck disable=SC1091
  source <(sed 's/\r$//' "${INSTALL_ROOT}/shared/.env.sync-worker")
  set +a
elif [[ -f "${INSTALL_ROOT}/.env.mis-email" ]]; then
  set -a
  # shellcheck disable=SC1091
  source <(sed 's/\r$//' "${INSTALL_ROOT}/.env.mis-email")
  set +a
fi

export NODE_ENV=production
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=8192}"
export TZ="${TZ:-Asia/Kolkata}"

IST_TODAY="$(TZ=Asia/Kolkata date +%Y-%m-%d)"
if [[ -z "${MIDNIGHT_SYNC_AS_OF:-}" ]]; then
  if TZ=Asia/Kolkata date -d yesterday +%Y-%m-%d >/dev/null 2>&1; then
    MIDNIGHT_SYNC_AS_OF="$(TZ=Asia/Kolkata date -d yesterday +%Y-%m-%d)"
  else
    MIDNIGHT_SYNC_AS_OF="$(TZ=Asia/Kolkata date -v-1d +%Y-%m-%d)"
  fi
fi
export MIDNIGHT_SYNC_AS_OF
AS_OF="$MIDNIGHT_SYNC_AS_OF"

STATE_DIR="${INSTALL_ROOT}/shared/logs/midnight-sync"
STATE_FILE="${STATE_DIR}/state-${AS_OF}.env"

echo "=== midnight-crm-delta sync-only $(TZ=Asia/Kolkata date -Iseconds) AS_OF=${AS_OF} TZ=${TZ:-system} ==="

# shellcheck source=vps-cron-gate.sh
source "${SCRIPT_DIR}/vps-cron-gate.sh"
vps_cron_gate_allow nightly_ytd_calls_export || exit 0

if ! command -v npm >/dev/null 2>&1; then
  FAIL_REASON="npm not found on PATH"
  echo "FATAL: ${FAIL_REASON}" >&2
  exit 1
fi

DEADLINE_HOUR="${MIDNIGHT_SYNC_DEADLINE_HOUR:-7}"
DEADLINE_MIN="${MIDNIGHT_SYNC_DEADLINE_MIN:-30}"
RETRY_SLEEP_SEC="${MIDNIGHT_SYNC_RETRY_SLEEP_SEC:-600}"
MAIL_EARLIEST_HOUR="${MIDNIGHT_MAIL_EARLIEST_HOUR:-7}"
MAIL_EARLIEST_MIN="${MIDNIGHT_MAIL_EARLIEST_MIN:-30}"
VERIFY_PASSES="${MIDNIGHT_VERIFY_PASSES:-3}"

past_deadline() {
  local now_h now_m
  now_h="$(TZ=Asia/Kolkata date +%H)"
  now_m="$(TZ=Asia/Kolkata date +%M)"
  # Force base-10 — %H can be 08/09 which bash treats as invalid octal.
  now_h=$((10#$now_h))
  now_m=$((10#$now_m))
  local dh=$((10#$DEADLINE_HOUR))
  local dm=$((10#$DEADLINE_MIN))
  if [[ "$now_h" -gt "$dh" ]]; then
    return 0
  fi
  if [[ "$now_h" -eq "$dh" && "$now_m" -ge "$dm" ]]; then
    return 0
  fi
  return 1
}

wait_until_mail_time() {
  while true; do
    local now_h now_m
    now_h="$(TZ=Asia/Kolkata date +%H)"
    now_m="$(TZ=Asia/Kolkata date +%M)"
    now_h=$((10#$now_h))
    now_m=$((10#$now_m))
    local mh=$((10#$MAIL_EARLIEST_HOUR))
    local mm=$((10#$MAIL_EARLIEST_MIN))
    if [[ "$now_h" -gt "$mh" ]]; then
      return 0
    fi
    if [[ "$now_h" -eq "$mh" && "$now_m" -ge "$mm" ]]; then
      return 0
    fi
    echo "=== waiting for mail window (${mh}:$(printf '%02d' "$mm") IST) — now ${now_h}:$(printf '%02d' "$now_m") ==="
    sleep 60
  done
}

# Kill pid and descendants so a long editedon-catchup cannot outlive the deadline.
kill_tree() {
  local pid=$1
  local children
  children=$(pgrep -P "$pid" 2>/dev/null || true)
  for c in $children; do
    kill_tree "$c"
  done
  kill "$pid" 2>/dev/null || true
}

# Run sync in background; poll deadline so FAILED fires even mid-catch-up.
run_sync_with_deadline() {
  bash "${SCRIPT_DIR}/midnight-calls-sync.sh" &
  local sync_pid=$!
  while kill -0 "$sync_pid" 2>/dev/null; do
    if past_deadline; then
      echo "FATAL: midnight calls sync still running at ${DEADLINE_HOUR}:$(printf '%02d' "$DEADLINE_MIN") IST — killing pid ${sync_pid}" >&2
      kill_tree "$sync_pid"
      wait "$sync_pid" 2>/dev/null || true
      return 1
    fi
    sleep 30
  done
  wait "$sync_pid"
  return $?
}

VERIFY_RESULT_JSON="${INSTALL_ROOT}/shared/logs/midnight-crm-verify-last-${AS_OF}.json"
YEAR_START="${AS_OF:0:4}-01-01"
repair_round=0
last_verify_sig=""

# Targeted fill for months verify flagged (small Δ like −7 is invisible to default MIN_GAP=20).
fill_verify_gap_months() {
  if [[ ! -f "$VERIFY_RESULT_JSON" ]]; then
    echo "→ no verify result JSON — YTD missing-TRN fill ${YEAR_START}..${AS_OF}"
    SYNC_HOT_GAP_MIN=1 npm run sync-worker:fill-hot-gaps -- --from "${YEAR_START}" --to "${AS_OF}" --skip-short-days \
      || echo "WARN: YTD fill-hot-gaps failed (non-fatal)"
    return 0
  fi
  local pairs
  pairs="$(python3 - "$VERIFY_RESULT_JSON" <<'PY' 2>/dev/null || true
import json, sys
p = sys.argv[1]
try:
    d = json.load(open(p))
except Exception:
    raise SystemExit(0)
for g in d.get("monthGapDetails") or []:
    print(f"{g.get('from','')}|{g.get('to','')}")
PY
)"
  if [[ -z "$pairs" ]]; then
    echo "→ verify JSON has no monthGapDetails — YTD missing-TRN fill ${YEAR_START}..${AS_OF}"
    SYNC_HOT_GAP_MIN=1 npm run sync-worker:fill-hot-gaps -- --from "${YEAR_START}" --to "${AS_OF}" --skip-short-days \
      || echo "WARN: YTD fill-hot-gaps failed (non-fatal)"
    return 0
  fi
  while IFS='|' read -r from to; do
    [[ -z "$from" || -z "$to" ]] && continue
    echo "→ fill gap month ${from}..${to} (SYNC_HOT_GAP_MIN=1)"
    SYNC_HOT_GAP_MIN=1 npm run sync-worker:fill-hot-gaps -- --from "${from}" --to "${to}" \
      || echo "WARN: fill-hot-gaps ${from}..${to} failed (non-fatal)"
  done <<< "$pairs"
}

midnight_repair() {
  repair_round=$((repair_round + 1))
  echo "=== midnight repair round ${repair_round} — catch-up + gap fill after verify mismatch ==="
  if [[ -f "$STATE_FILE" ]]; then
    grep -vE '^done:(editedon-catchup|fill-hot-gaps|reconcile-open-cancel)$' "$STATE_FILE" >"${STATE_FILE}.tmp" || true
    mv "${STATE_FILE}.tmp" "$STATE_FILE"
  fi

  # Round 1+: last-7d repair cannot fix earlier-month gaps. Fill the flagged month(s)
  # (or YTD missing TRNs) with MIN_GAP=1 so a −7 shortfall is not ignored.
  fill_verify_gap_months

  # Also re-run rolling catch-up; expand fill window to year-start so checkpointed
  # fill-hot-gaps step covers earlier months if gap JSON was empty.
  export MIDNIGHT_REPAIR_FILL_FROM="${YEAR_START}"
  export SYNC_HOT_GAP_MIN=1
  run_sync_with_deadline || true
  unset MIDNIGHT_REPAIR_FILL_FROM
}

run_verify() {
  MIDNIGHT_SYNC_AS_OF="${AS_OF}" npm run sync-worker:midnight-crm-verify -- --as-of "${AS_OF}"
}

verify_signature() {
  if [[ ! -f "$VERIFY_RESULT_JSON" ]]; then
    echo ""
    return 0
  fi
  python3 - "$VERIFY_RESULT_JSON" <<'PY' 2>/dev/null || true
import json, sys
d = json.load(open(sys.argv[1]))
print(f"{d.get('hotTotal')}:{d.get('crmTotal')}:{d.get('monthGaps')}:{d.get('sampleMismatches')}")
PY
}

attempt=1
while true; do
  echo "=== midnight calls sync attempt ${attempt} $(TZ=Asia/Kolkata date -Iseconds) deadline=${DEADLINE_HOUR}:$(printf '%02d' "$DEADLINE_MIN") IST ==="
  set +e
  run_sync_with_deadline
  sync_rc=$?
  set -e
  if [[ "$sync_rc" -eq 0 ]]; then
    echo "=== midnight calls sync ok ==="
    break
  fi
  if past_deadline; then
    FAIL_REASON="midnight calls sync failed — past ${DEADLINE_HOUR}:$(printf '%02d' "$DEADLINE_MIN") IST deadline"
    echo "FATAL: ${FAIL_REASON}" >&2
    exit 1
  fi
  echo "=== midnight calls sync retry in ${RETRY_SLEEP_SEC}s ==="
  sleep "$RETRY_SLEEP_SEC"
  attempt=$((attempt + 1))
done

echo "=== CRM verify ${VERIFY_PASSES}× consecutive (hot totals/months/sample must match CRM) ==="
consecutive=0
while [[ "$consecutive" -lt "$VERIFY_PASSES" ]]; do
  if run_verify; then
    consecutive=$((consecutive + 1))
    echo "=== verify pass ${consecutive}/${VERIFY_PASSES} ==="
    if [[ "$consecutive" -lt "$VERIFY_PASSES" ]] && past_deadline; then
      FAIL_REASON="verify only ${consecutive}/${VERIFY_PASSES} at ${DEADLINE_HOUR}:$(printf '%02d' "$DEADLINE_MIN") IST — sending FAILED"
      echo "FATAL: ${FAIL_REASON}" >&2
      exit 1
    fi
  else
    consecutive=0
    echo "=== verify FAIL — repair and retry (need ${VERIFY_PASSES} consecutive passes) ===" >&2
    if past_deadline; then
      FAIL_REASON="verify failed past ${DEADLINE_HOUR}:$(printf '%02d' "$DEADLINE_MIN") IST deadline — verify status FAILED"
      echo "FATAL: ${FAIL_REASON}" >&2
      exit 1
    fi
    sig="$(verify_signature)"
    if [[ -n "$sig" && "$sig" == "$last_verify_sig" && "$repair_round" -ge 2 ]]; then
      # Same hot/crm/monthGaps after two repair rounds — stop burning CPU until deadline.
      echo "=== verify unchanged (${sig}) after ${repair_round} repairs — idle until deadline (no more catch-up loops) ===" >&2
      while ! past_deadline; do
        sleep 300
      done
      FAIL_REASON="verify stuck at ${sig} through ${DEADLINE_HOUR}:$(printf '%02d' "$DEADLINE_MIN") IST — MIS blocked until gap filled"
      echo "FATAL: ${FAIL_REASON}" >&2
      exit 1
    fi
    last_verify_sig="$sig"
    midnight_repair
    sleep 120
  fi
done

VERIFY_MARKER="${INSTALL_ROOT}/shared/logs/midnight-crm-verify-ok-${AS_OF}"
touch "$VERIFY_MARKER"
echo "=== verify OK ${VERIFY_PASSES}/${VERIFY_PASSES} — marker ${VERIFY_MARKER} ==="

FAIL_MARKER="${INSTALL_ROOT}/shared/logs/midnight-regional-fail-mailed-${AS_OF}"
if [[ -f "$FAIL_MARKER" ]]; then
  echo "=== SKIP SUCCESS mail — FAILED already mailed for AS_OF=${AS_OF} ==="
  exit 0
fi

wait_until_mail_time

echo "=== midnight-crm-delta mail $(TZ=Asia/Kolkata date -Iseconds) AS_OF=${AS_OF} (after sync + ${VERIFY_PASSES}× verify, ≥${MAIL_EARLIEST_HOUR}:$(printf '%02d' "$((10#$MAIL_EARLIEST_MIN))") IST) ==="
if bash "${SCRIPT_DIR}/midnight-crm-delta-mail.sh"; then
  echo "=== midnight-crm-delta complete ==="
else
  FAIL_REASON="verify OK but midnight verify SUCCESS mail send failed"
  echo "FATAL: ${FAIL_REASON}" >&2
  exit 1
fi
