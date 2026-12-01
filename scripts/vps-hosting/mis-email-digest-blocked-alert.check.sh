#!/usr/bin/env bash
# Assert Morning MIS blocked alert waits until 02:00 IST (not midnight).
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
grep -q 'MIS_EMAIL_BLOCKED_ALERT_AFTER_HOUR:-2' "${dir}/mis-email-digest.sh"
grep -q 'IST_HOUR < BLOCKED_ALERT_AFTER_HOUR' "${dir}/mis-email-digest.sh"
grep -q '0 2 \* \* \*' "${dir}/install-midnight-crm-delta-watchdog-vps.sh"
! grep -q '30 0 \* \* \*' "${dir}/install-midnight-crm-delta-watchdog-vps.sh"
echo 'mis-email-digest blocked-alert hour gate ok'
