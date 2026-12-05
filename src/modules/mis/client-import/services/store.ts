import { withAppClient, appDatabaseBulkStatementTimeoutMs } from '@/lib/read-model/db';
import { deleteImportFile, saveImportFile } from '@/modules/mis/client-import/services/file-store';
import { saveBatchFileBlob } from '@/modules/mis/client-import/services/batch-file';
import {
  applyNewBatchRowStats,
  recomputeBatchRowStatsForSource,
} from '@/modules/mis/client-import/services/config';
import type { ImportResult, NormalizedClientRow } from '@/modules/mis/client-import/services/types';

/** Array-unnest insert: ~15 cols as arrays, stay well under memory / packet limits. */
const INSERT_BATCH_SIZE = 5000;

function logStorePhase(phase: string, startedAt: number, extra?: string): void {
  const ms = Date.now() - startedAt;
  console.info(
    `[mis-client-import] store ${phase} ${ms}ms${extra ? ` ${extra}` : ''}`
  );
}

export async function storeImportBatch(params: {
  sourceId: string;
  sourceCode: string;
  uploadedBy: string;
  fileName: string;
  fileBuffer: Buffer;
  rows: NormalizedClientRow[];
  errorCount: number;
}): Promise<ImportResult> {
  const { sourceId, sourceCode, uploadedBy, fileName, fileBuffer, rows, errorCount } = params;
  const storeStartedAt = Date.now();

  let filterStart: string | null = null;
  let filterEnd: string | null = null;
  for (const row of rows) {
    if (!row.logged_at) continue;
    const iso = row.logged_at.toISOString().slice(0, 10);
    if (!filterStart || iso < filterStart) filterStart = iso;
    if (!filterEnd || iso > filterEnd) filterEnd = iso;
  }

  return withAppClient(
    async (client) => {
      await client.query('BEGIN');
      let batchId = '';
      let storedFilePath: string | null = null;
      try {
        await client.query(
          `
          UPDATE mis_client_import_batches
          SET is_active = false
          WHERE source_id = $1::uuid AND is_active = true AND status = 'completed'
          `,
          [sourceId]
        );

        const batchRes = await client.query<{ batch_id: string }>(
          `
          INSERT INTO mis_client_import_batches
            (source_id, uploaded_by, file_name, filter_start, filter_end, row_count, error_count, status, is_active)
          VALUES ($1::uuid, $2::uuid, $3, $4::date, $5::date, $6, $7, 'completed', true)
          RETURNING batch_id
          `,
          [sourceId, uploadedBy, fileName, filterStart, filterEnd, rows.length, errorCount]
        );
        batchId = batchRes.rows[0].batch_id;

        const fileStartedAt = Date.now();
        storedFilePath = await saveImportFile({
          sourceCode,
          batchId,
          fileName,
          buffer: fileBuffer,
        });
        logStorePhase('disk-file', fileStartedAt, `${(fileBuffer.length / (1024 * 1024)).toFixed(1)}MB`);

        await client.query(
          `UPDATE mis_client_import_batches SET stored_file_path = $2 WHERE batch_id = $1::uuid`,
          [batchId, storedFilePath]
        );

        const insertStartedAt = Date.now();
        for (let i = 0; i < rows.length; i += INSERT_BATCH_SIZE) {
          const chunk = rows.slice(i, i + INSERT_BATCH_SIZE);
          const callKeys: string[] = new Array(chunk.length);
          const loggedAts: (Date | null)[] = new Array(chunk.length);
          const solvedAts: (Date | null)[] = new Array(chunk.length);
          const statusBuckets: string[] = new Array(chunk.length);
          const statusLabels: string[] = new Array(chunk.length);
          const regions: string[] = new Array(chunk.length);
          const states: (string | null)[] = new Array(chunk.length);
          const branchLabels: (string | null)[] = new Array(chunk.length);
          const complaints: (string | null)[] = new Array(chunk.length);
          const callTypes: (string | null)[] = new Array(chunk.length);
          const partPending: boolean[] = new Array(chunk.length);
          const engineerNames: (string | null)[] = new Array(chunk.length);
          const rawJson: string[] = new Array(chunk.length);

          for (let j = 0; j < chunk.length; j++) {
            const row = chunk[j];
            callKeys[j] = row.call_key;
            loggedAts[j] = row.logged_at;
            solvedAts[j] = row.solved_at;
            statusBuckets[j] = row.status_bucket;
            statusLabels[j] = row.status_label;
            regions[j] = row.region;
            states[j] = row.state;
            branchLabels[j] = row.branch_label;
            complaints[j] = row.complaint;
            callTypes[j] = row.call_type;
            partPending[j] = row.is_part_pending;
            engineerNames[j] = row.engineer_name;
            rawJson[j] = JSON.stringify(row.raw);
          }

          // Fresh batch_id — plain INSERT via unnest (ON CONFLICT was pure overhead).
          await client.query(
            `
            INSERT INTO mis_client_import_rows
              (batch_id, source_id, call_key, logged_at, solved_at, status_bucket, status_label,
               region, state, branch_label, complaint, call_type, is_part_pending, engineer_name, raw)
            SELECT
              $1::uuid,
              $2::uuid,
              t.call_key,
              t.logged_at,
              t.solved_at,
              t.status_bucket::status_bucket_type,
              t.status_label,
              t.region,
              t.state,
              t.branch_label,
              t.complaint,
              t.call_type,
              t.is_part_pending,
              t.engineer_name,
              t.raw::jsonb
            FROM unnest(
              $3::text[],
              $4::timestamptz[],
              $5::timestamptz[],
              $6::text[],
              $7::text[],
              $8::text[],
              $9::text[],
              $10::text[],
              $11::text[],
              $12::text[],
              $13::boolean[],
              $14::text[],
              $15::text[]
            ) AS t(
              call_key, logged_at, solved_at, status_bucket, status_label,
              region, state, branch_label, complaint, call_type, is_part_pending, engineer_name, raw
            )
            `,
            [
              batchId,
              sourceId,
              callKeys,
              loggedAts,
              solvedAts,
              statusBuckets,
              statusLabels,
              regions,
              states,
              branchLabels,
              complaints,
              callTypes,
              partPending,
              engineerNames,
              rawJson,
            ]
          );
        }
        logStorePhase('insert-rows', insertStartedAt, `${rows.length} rows`);

        const statsStartedAt = Date.now();
        await applyNewBatchRowStats(sourceId, batchId, client, { sourceCode });
        logStorePhase('row-stats', statsStartedAt);

        await client.query('COMMIT');
        logStorePhase('commit-total', storeStartedAt, `batch=${batchId}`);

        // Disk already has the file; blob is backup for download — don't block the HTTP response.
        void saveBatchFileBlob(batchId, fileBuffer).catch((blobErr) => {
          console.warn(
            '[mis-client-import] stored_file_blob save failed (run db:apply-read-model for migration 15):',
            blobErr
          );
        });

        return {
          batchId,
          rowCount: rows.length,
          errorCount,
          errors: [],
          warnings: [],
          filterStart,
          filterEnd,
        };
      } catch (err) {
        await client.query('ROLLBACK');
        if (storedFilePath) {
          await deleteImportFile(storedFilePath);
        }
        throw err;
      }
    },
    { statementTimeoutMs: appDatabaseBulkStatementTimeoutMs() }
  );
}

export async function deleteImportBatch(batchId: string): Promise<{
  deleted: boolean;
  storedFilePath: string | null;
}> {
  return withAppClient(async (client) => {
    const res = await client.query<{ stored_file_path: string | null; source_id: string }>(
      `SELECT stored_file_path, source_id FROM mis_client_import_batches WHERE batch_id = $1::uuid`,
      [batchId]
    );
    const row = res.rows[0];
    if (!row) return { deleted: false, storedFilePath: null };

    await client.query(`DELETE FROM mis_client_import_batches WHERE batch_id = $1::uuid`, [batchId]);
    try {
      await recomputeBatchRowStatsForSource(row.source_id, client);
    } catch (err) {
      console.warn('[mis-client-import] batch row stats recompute after delete failed:', err);
    }
    return { deleted: true, storedFilePath: row.stored_file_path };
  });
}
