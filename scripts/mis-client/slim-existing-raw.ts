/**
 * Slim mis_client_import_rows.raw in place for live rows (keep report keys only).
 * Does NOT delete rows or batches — use purge-old-import-files for >7 day cleanup.
 *
 *   npx tsx scripts/mis-client/slim-existing-raw.ts
 *   DRY_RUN=1 npx tsx scripts/mis-client/slim-existing-raw.ts
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { withAppClient, appDatabaseBulkStatementTimeoutMs } from '@/lib/read-model/db';
import { MIS_CLIENT_RAW_KEEP_KEYS } from '@/modules/mis/client-import/services/slim-raw';

config({ path: resolve(process.cwd(), '.env.local') });
config({ path: resolve(process.cwd(), '.env') });

const dryRun = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
const keys = [...MIS_CLIENT_RAW_KEEP_KEYS];

async function main(): Promise<void> {
  await withAppClient(
    async (client) => {
      const before = await client.query<{ n: string; keys_avg: string }>(
        `
        SELECT count(*)::text AS n,
               round(avg((SELECT count(*) FROM jsonb_object_keys(r.raw))))::text AS keys_avg
        FROM mis_client_import_rows r
        `
      );
      console.log(
        `[slim-raw] live rows=${before.rows[0]?.n} avg_keys=${before.rows[0]?.keys_avg} dryRun=${dryRun}`
      );
      if (dryRun) return;

      const res = await client.query(
        `
        UPDATE mis_client_import_rows
        SET raw = (
          SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
          FROM jsonb_each(raw) AS e
          WHERE e.key = ANY($1::text[])
        )
        WHERE EXISTS (
          SELECT 1 FROM jsonb_object_keys(raw) AS k(key)
          WHERE k.key <> ALL($1::text[])
        )
        `,
        [keys]
      );
      console.log(`[slim-raw] updated=${res.rowCount ?? 0}`);

      const after = await client.query<{ keys_avg: string }>(
        `
        SELECT round(avg((SELECT count(*) FROM jsonb_object_keys(r.raw))))::text AS keys_avg
        FROM mis_client_import_rows r
        `
      );
      console.log(`[slim-raw] avg_keys_after=${after.rows[0]?.keys_avg}`);
    },
    { statementTimeoutMs: appDatabaseBulkStatementTimeoutMs() }
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
