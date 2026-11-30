import { readFileSync } from 'node:fs';
import pg from 'pg';

function loadEnv(path) {
  const text = readFileSync(path, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    if (!process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}

loadEnv('.env.local');
const url = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
const c = new pg.Client({ connectionString: url, ssl: false });
await c.connect();

const since = '2026-11-13 18:00+05:30';

const audit = await c.query(
  `select created_at at time zone 'Asia/Kolkata' as ist, event_type, result, actor_email, route, target_label, status_code, metadata
   from security_audit_events
   where created_at >= $1::timestamptz
     and (
       event_type ilike '%mis%'
       or event_type ilike '%digest%'
       or event_type ilike '%mail%'
       or event_type ilike '%sync%'
       or coalesce(route,'') ilike '%mis-email%'
       or coalesce(target_label,'') ilike '%MIS%'
     )
   order by created_at desc
   limit 60`,
  [since]
);
console.log('=== audit ===');
console.log(JSON.stringify(audit.rows, null, 2));

const sendLog = await c.query(
  `select triggered_at at time zone 'Asia/Kolkata' as ist, recipient_email, sent_to, status, error, rule_id
   from mis_email_routing_send_log
   where triggered_at >= $1::timestamptz
   order by triggered_at desc
   limit 40`,
  [since]
);
console.log('=== routing send log ===');
console.log(JSON.stringify(sendLog.rows, null, 2));

const jobs = await c.query(
  `select created_at at time zone 'Asia/Kolkata' as ist, status, message, sent, error_message
   from mis_email_send_jobs
   where created_at >= $1::timestamptz
   order by created_at desc
   limit 20`,
  [since]
);
console.log('=== send jobs ===');
console.log(JSON.stringify(jobs.rows, null, 2));

const types = await c.query(
  `select event_type, count(*)
   from security_audit_events
   where created_at >= $1::timestamptz
   group by 1
   order by 2 desc
   limit 40`,
  [since]
);
console.log('=== event types today ===');
console.log(JSON.stringify(types.rows, null, 2));

await c.end();
