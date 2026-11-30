#!/usr/bin/env bash
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bash -n "${dir}/midnight-regional-fail-mail.inc.sh"
bash -n "${dir}/nightly-ytd-calls-export.sh"
bash -n "${dir}/midnight-crm-delta-mail-fallback.sh"
grep -q 'FAILED: Midnight verify' "${dir}/midnight-regional-fail-mail.inc.sh"
grep -q 'send_midnight_verify_ok_mail' "${dir}/midnight-regional-fail-mail.inc.sh"
grep -q 'send_midnight_verify_ok_mail' "${dir}/midnight-crm-delta-mail.sh"
grep -q 'send_midnight_regional_fail_mail' "${dir}/nightly-ytd-calls-export.sh"
grep -q 'send_midnight_regional_fail_mail' "${dir}/midnight-crm-delta-mail-fallback.sh"
grep -qv 'mis-email:midnight-crm-delta' "${dir}/midnight-crm-delta-mail.sh"
echo 'midnight-regional-fail-mail ok'
