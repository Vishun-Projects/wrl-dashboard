export const VPS_CRON_JOB_IDS = [
  'mis_email_digest',
  'mis_email_test',
  'mis_email_watchdog',
  'mis_client_purge',
  'vacuum_full_mis_rows',
  'sync_worker_health',
  'nightly_ytd_calls_export',
  'midnight_crm_delta_mail',
  'midnight_crm_delta_watchdog',
  'cancelled_call_digest',
  'subcontractor_stock',
  'evening_ops_sequencer',
  'call_visits_sync',
  'morning_cancelled_compressor_sync',
] as const;

export type VpsCronJobId = (typeof VPS_CRON_JOB_IDS)[number];

export type VpsCronJobDef = {
  id: VpsCronJobId;
  label: string;
  schedule: string;
  script: string;
};

export const VPS_CRON_CATALOG: readonly VpsCronJobDef[] = [
  {
    id: 'mis_email_digest',
    label: 'MIS email digest',
    schedule: 'Every 15 min Mon–Sat IST (send times from portal prefs)',
    script: 'mis-email-digest.sh',
  },
  {
    id: 'mis_email_test',
    label: 'MIS email test digest',
    schedule: 'Test cron hour (often 14:00 IST) → test To only',
    script: 'mis-email-test-digest.sh',
  },
  {
    id: 'mis_email_watchdog',
    label: 'MIS morning watchdog',
    schedule: '~09:50 IST Mon–Sat (alerts if morning digest failed)',
    script: 'mis-email-morning-watchdog.sh',
  },
  {
    id: 'mis_client_purge',
    label: 'MIS client import file purge',
    schedule: '~03:15 IST daily (files older than 7 days)',
    script: 'mis-client-purge-old-files.sh',
  },
  {
    id: 'vacuum_full_mis_rows',
    label: 'Database VACUUM FULL (MIS Rows)',
    schedule: '00:00 IST Sunday (Saturday night)',
    script: 'vacuum-full-mis-rows.sh',
  },
  {
    id: 'sync_worker_health',
    label: 'Sync worker health watchdog',
    schedule: 'Every 15 min IST (crash-loop / stale watermark → mail)',
    script: 'sync-worker-health-watchdog.sh',
  },
  {
    id: 'nightly_ytd_calls_export',
    label: 'Midnight calls sync',
    schedule: '00:00 IST daily — sync until 07:30, then SUCCESS/FAILED verify-marker mail',
    script: 'nightly-ytd-calls-export.sh',
  },
  {
    id: 'midnight_crm_delta_mail',
    label: 'Midnight verify status mail fallback',
    schedule: '07:30 IST — SUCCESS if verify marker OK, else FAILED (no Excel)',
    script: 'midnight-crm-delta-mail-fallback.sh',
  },
  {
    id: 'midnight_crm_delta_watchdog',
    label: 'Midnight sync/verify watchdog',
    schedule: '00:30 + 02:00 IST daily (mail if verify SUCCESS marker missing)',
    script: 'midnight-crm-delta-watchdog.sh',
  },
  {
    id: 'cancelled_call_digest',
    label: 'Cancelled call daily digest',
    schedule: 'Evening ops 16:00 IST only (force→ops; no */15 poller)',
    script: 'cancelled-call-digest.sh',
  },
  {
    id: 'subcontractor_stock',
    label: 'Subcontractor SAP stock reconciliation',
    schedule: 'Evening ops 16:00 IST only (extract/reconcile + force→ops; no */15 poller)',
    script: 'subcontractor-stock-cron.sh',
  },
  {
    id: 'evening_ops_sequencer',
    label: 'Evening ops mail sequencer',
    schedule: '16:00 IST daily (inventory + probe mails to ops → final OK/FAIL status)',
    script: 'evening-ops-sequencer.sh',
  },
  {
    id: 'call_visits_sync',
    label: 'Call visits sync',
    schedule: 'Every 2 hours IST (full backfill, then edited visits)',
    script: 'call-visits-sync.sh',
  },
  {
    id: 'morning_cancelled_compressor_sync',
    label: 'Morning sync (TE / Athena / ARCP / mirror / defective / cancelled / barcodes)',
    schedule: '08:00 IST daily (replaces 3‑min daemon)',
    script: 'morning-cancelled-compressor-sync.sh',
  },
] as const;

export function isVpsCronJobId(value: unknown): value is VpsCronJobId {
  return typeof value === 'string' && (VPS_CRON_JOB_IDS as readonly string[]).includes(value);
}
