import { loadSourceConfigByCode } from '@/modules/mis/client-import/services/config';
import {
  emptyFileMessage,
  parseImportFile,
  sourceMismatchMessage,
} from '@/modules/mis/client-import/services/detect-parse';
import { normalizeClientRows } from '@/modules/mis/client-import/services/normalize';
import { purgeExpiredImportStoredFiles } from '@/modules/mis/client-import/services/purge-old-files';
import { storeImportBatch } from '@/modules/mis/client-import/services/store';
import type { ImportResult } from '@/modules/mis/client-import/services/types';

export async function processClientMisUpload(params: {
  sourceCode: string;
  fileName: string;
  buffer: Buffer;
  uploadedBy: string;
}): Promise<ImportResult & { warnings: string[]; errors: { row: number; message: string }[] }> {
  const startedAt = Date.now();
  const config = await loadSourceConfigByCode(params.sourceCode);
  if (!config) {
    throw new Error(`Unknown client source: ${params.sourceCode}`);
  }

  const parseStartedAt = Date.now();
  const parsed = await parseImportFile(params.buffer, params.fileName, config);
  console.info(
    `[mis-client-import] parse ${Date.now() - parseStartedAt}ms rows=${parsed.rawRows.length} file=${params.fileName}`
  );
  const parseWarnings = [...parsed.warnings];

  const mismatch = sourceMismatchMessage(parsed.sniffedSource, config.code);
  if (mismatch) {
    throw new Error(mismatch);
  }

  if (parsed.rawRows.length === 0) {
    throw new Error(
      emptyFileMessage(
        params.fileName,
        parsed.detectedFormat,
        parsed.sniffedSource,
        parsed.detectedHeaderRow
      )
    );
  }

  const normalizeStartedAt = Date.now();
  const { rows, errors, warnings } = normalizeClientRows(config, parsed.rawRows);
  console.info(
    `[mis-client-import] normalize ${Date.now() - normalizeStartedAt}ms kept=${rows.length} errors=${errors.length}`
  );
  const allWarnings = [...parseWarnings, ...warnings];

  if (rows.length === 0) {
    return {
      batchId: '',
      rowCount: 0,
      errorCount: errors.length,
      errors: errors.slice(0, 50),
      warnings: allWarnings,
      filterStart: null,
      filterEnd: null,
    };
  }

  const stored = await storeImportBatch({
    sourceId: config.id,
    sourceCode: config.code,
    uploadedBy: params.uploadedBy,
    fileName: params.fileName,
    fileBuffer: params.buffer,
    rows,
    errorCount: errors.length,
  });

  console.info(
    `[mis-client-import] process-total ${Date.now() - startedAt}ms batch=${stored.batchId} rows=${stored.rowCount}`
  );

  // Rows + uploaded files older than 7 days only — does not touch recent batches.
  void purgeExpiredImportStoredFiles().catch((err) => {
    console.warn('[mis-client-import] post-import >7d purge failed:', err);
  });

  return {
    ...stored,
    errors: errors.slice(0, 50),
    warnings: allWarnings,
  };
}
