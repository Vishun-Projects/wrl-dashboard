/**
 * Big units .xlsx import — same wire pattern as MIS client-import / spare-stock:
 * parse in the browser, gzip JSON row batches, bisect if the platform returns 413.
 */
import { gzipBlobForMisUpload } from '@/modules/mis/client-import/services/upload-gzip';
import {
  parseUnitsWorkbook,
  type UnitParseRow,
} from '@/modules/warranty-provision/units-parse';

export const WARRANTY_PROVISION_API = '/api/report/warranty-provision';

/** Starting batch size; bisects automatically under Vercel ~4.5 MB body cap. */
export const UNITS_COMMIT_BATCH = 1_500;

function isWireTooLarge(message: string): boolean {
  return /function_payload|payload.?too.?large|entity too large|request en/i.test(message);
}

export async function readWarrantyApiJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    const clipped = text.replace(/\s+/g, ' ').trim().slice(0, 180);
    if (isWireTooLarge(clipped) || res.status === 413) {
      throw new Error(
        'Upload too large for this server. Retry — rows are sent in smaller batches.'
      );
    }
    throw new Error(clipped || `Request failed (${res.status})`);
  }
}

async function postCommitBatch(rows: UnitParseRow[]): Promise<number> {
  const json = new Blob([JSON.stringify(rows)], { type: 'application/json' });
  const { blob, encoding } = await gzipBlobForMisUpload(json);

  const form = new FormData();
  form.set('rows', blob, 'rows.json');
  if (encoding) form.set('contentEncoding', encoding);

  const res = await fetch(`${WARRANTY_PROVISION_API}?mode=units-commit`, {
    method: 'POST',
    credentials: 'include',
    body: form,
  });
  const data = await readWarrantyApiJson(res);
  const err =
    typeof data.error === 'string' && data.error.trim()
      ? data.error.trim()
      : `Import failed (${res.status})`;
  if (isWireTooLarge(err) || res.status === 413) {
    throw new Error('FUNCTION_PAYLOAD_TOO_LARGE');
  }
  if (!res.ok) throw new Error(err);
  return Number(data.upserted) || 0;
}

async function postCommitBatchWithBisect(rows: UnitParseRow[]): Promise<number> {
  try {
    return await postCommitBatch(rows);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (rows.length > 1 && (msg === 'FUNCTION_PAYLOAD_TOO_LARGE' || isWireTooLarge(msg))) {
      const mid = Math.ceil(rows.length / 2);
      const a = await postCommitBatchWithBisect(rows.slice(0, mid));
      const b = await postCommitBatchWithBisect(rows.slice(mid));
      return a + b;
    }
    throw err;
  }
}

export type UnitsUploadResult = {
  upserted: number;
  valid: number;
  errorCount: number;
  errors: UnitParseRow[];
};

export async function importWarrantyUnitsFile(
  file: File,
  onProgress?: (label: string) => void
): Promise<UnitsUploadResult> {
  onProgress?.('Parsing workbook…');
  const buf = await file.arrayBuffer();
  const parsed = await parseUnitsWorkbook(buf);
  if (!parsed.rows.length) {
    return {
      upserted: 0,
      valid: 0,
      errorCount: parsed.errors.length,
      errors: parsed.errors.slice(0, 200),
    };
  }

  let upserted = 0;
  const total = parsed.rows.length;
  for (let i = 0; i < total; i += UNITS_COMMIT_BATCH) {
    const chunk = parsed.rows.slice(i, i + UNITS_COMMIT_BATCH);
    const done = Math.min(i + chunk.length, total);
    onProgress?.(
      `Uploading ${done.toLocaleString('en-IN')} / ${total.toLocaleString('en-IN')}…`
    );
    upserted += await postCommitBatchWithBisect(chunk);
  }

  return {
    upserted,
    valid: parsed.rows.length,
    errorCount: parsed.errors.length,
    errors: parsed.errors.slice(0, 200),
  };
}
