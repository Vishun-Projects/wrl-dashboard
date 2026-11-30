import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parallelAppClients,
  withAppClient,
  appDatabaseBulkStatementTimeoutMs,
} from '@/lib/read-model/db';
import { assignResolvedCalls, extractCallNumbers } from '@/modules/spare-stock-analysis/server/call-no';
import { DEFECTIVE_COMPRESSOR_MATERIAL } from '@/modules/spare-stock-analysis/server/txn-type';
import { cellText } from '@/modules/spare-stock-analysis/parse-mb51';
import { isSpareStockPlantExcluded, SPARE_STOCK_EXCLUDED_PLANTS } from '@/modules/spare-stock-analysis/plants';
import {
  spareStockPlantLabels,
  spareStockSupplierLabels,
} from '@/modules/spare-stock-analysis/server/office-scope';
import type {
  DefectiveReturnResponse,
  SpareStockBreakdownRow,
  SpareStockDbDupesChoice,
  SpareStockDupPreviewRow,
  SpareStockImportPreview,
  SpareStockImportResponse,
  SpareStockInFileDupesChoice,
  SpareStockKpis,
  SpareStockLastImport,
  SpareStockMovementRow,
  SpareStockOptionsResponse,
  SpareStockParsedRow,
  SpareStockPartRow,
  SpareStockPlantMaterialRow,
  SpareStockRowsResponse,
  SpareStockAggStatus,
  SpareStockSummaryResponse,
  SpareStockTxnType,
  SpareStockUnmappedMvt,
} from '@/modules/spare-stock-analysis/types';

export type SpareStockDashFilters = {
  startDate: string;
  endDate: string;
  plants: string[];
  suppliers: string[];
  materials: string[];
  uoms: string[];
  allowedPlants: string[] | null;
};

/**
 * Pre-aggregated blank-SLOC × mapped MvT daily buckets (see ensureSpareStockDaily).
 * `qty` is already sum(abs(line qty)) — KPI_SELECT still uses ABS(qty) safely.
 */
const STOCK_FROM = `FROM spare_stock_mvt_daily stock`;

/** Process-local: skip meta round-trip after a successful rebuild/check. */
let dailyReady: {
  importId: string;
  movementCount: number;
  plantMaterialCount: number;
} | null = null;
let unmappedCache: { importId: string; rows: SpareStockUnmappedMvt[] } | null = null;

const AGG_PROGRESS_PATH = path.join(os.tmpdir(), 'fast-close-spare-stock-agg-progress.json');

let aggProgress: SpareStockAggStatus = {
  status: 'idle',
  importId: '',
  done: 0,
  total: 0,
  percent: 0,
  label: '',
};

function setAggProgress(patch: Partial<SpareStockAggStatus>): void {
  aggProgress = { ...aggProgress, ...patch };
  if (aggProgress.total > 0) {
    aggProgress.percent = Math.min(
      100,
      Math.round((100 * aggProgress.done) / aggProgress.total)
    );
  } else {
    aggProgress.percent = aggProgress.status === 'ready' ? 100 : 0;
  }
  try {
    fs.writeFileSync(AGG_PROGRESS_PATH, JSON.stringify(aggProgress));
  } catch {
    /* best-effort for UI polls across route isolates */
  }
}

export function getSpareStockAggStatus(): SpareStockAggStatus {
  try {
    const raw = fs.readFileSync(AGG_PROGRESS_PATH, 'utf8');
    const parsed = JSON.parse(raw) as SpareStockAggStatus;
    if (parsed && typeof parsed.status === 'string') return parsed;
  } catch {
    /* fall through */
  }
  return { ...aggProgress };
}

/**
 * Opening: if start ≤ 2025-01-31 → 0 + in-period 561; else all 561 + non-opening
 * effect on [2025-02-01, start). Period receipt/consumption are negative (effect × |qty|).
 */
const KPI_SELECT = `
  COALESCE(
    CASE WHEN $START::date <= DATE '2025-01-31' THEN 0::numeric
    ELSE
      COALESCE(SUM(ABS(qty)) FILTER (WHERE kind = 'opening'), 0)
      + COALESCE(SUM(effect * ABS(qty)) FILTER (
          WHERE kind <> 'opening'
            AND posting_date >= DATE '2025-02-01'
            AND posting_date < $START::date
        ), 0)
    END
  , 0)
  + COALESCE(SUM(ABS(qty)) FILTER (
      WHERE kind = 'opening'
        AND $START::date <= DATE '2025-01-31'
        AND posting_date BETWEEN $START::date AND $END::date
    ), 0)
  AS opening,
  COALESCE(SUM(effect * ABS(qty)) FILTER (
    WHERE kind = 'receipt' AND posting_date BETWEEN $START::date AND $END::date
  ), 0) AS received,
  COALESCE(SUM(effect * ABS(qty)) FILTER (
    WHERE kind = 'issued' AND posting_date BETWEEN $START::date AND $END::date
  ), 0) AS issued,
  COALESCE(SUM(effect * ABS(qty)) FILTER (
    WHERE kind = 'consumption' AND posting_date BETWEEN $START::date AND $END::date
  ), 0) AS consumption
`;

/** 2303393 COMPRESSOR (D) is tracked on the defective-returns report, not regular stock. */
const STOCK_EXCLUDE_DEFECTIVE = `AND material IS DISTINCT FROM '${DEFECTIVE_COMPRESSOR_MATERIAL}'`;

function num(v: unknown): number {
  return Number(v) || 0;
}

function toKpis(row: {
  opening?: unknown;
  received?: unknown;
  issued?: unknown;
  consumption?: unknown;
}): SpareStockKpis {
  const opening = num(row.opening);
  const received = num(row.received);
  const issued = num(row.issued);
  const consumption = num(row.consumption);
  return {
    opening,
    received,
    issued,
    consumption,
    closing: opening + issued + received + consumption,
  };
}

function buildScopeWhere(
  filters: Pick<
    SpareStockDashFilters,
    'plants' | 'suppliers' | 'materials' | 'uoms' | 'allowedPlants'
  >,
  startIdx = 1
): { sql: string; values: unknown[]; next: number } {
  const conds: string[] = ['1=1'];
  const values: unknown[] = [];
  let i = startIdx;
  if (filters.allowedPlants != null) {
    conds.push(`plant = ANY($${i++}::text[])`);
    values.push(filters.allowedPlants);
  }
  if (filters.plants.length) {
    conds.push(`plant = ANY($${i++}::text[])`);
    values.push(filters.plants);
  }
  if (filters.suppliers.length) {
    conds.push(`supplier = ANY($${i++}::text[])`);
    values.push(filters.suppliers);
  }
  if (filters.materials.length) {
    conds.push(`material = ANY($${i++}::text[])`);
    values.push(filters.materials);
  }
  if (filters.uoms.length) {
    conds.push(`uom = ANY($${i++}::text[])`);
    values.push(filters.uoms);
  }
  return { sql: conds.join(' AND '), values, next: i };
}

function bindKpiSql(sql: string, startIdx: number): { sql: string; startPh: string; endPh: string } {
  const startPh = `$${startIdx}`;
  const endPh = `$${startIdx + 1}`;
  return {
    sql: sql.replaceAll('$START', startPh).replaceAll('$END', endPh),
    startPh,
    endPh,
  };
}

const INSERT_COLS = `
  row_key, import_id, plant, mat_doc, doc_date, posting_date, material, material_description,
  location, uom, qty, lc_amount, mvt, mvt_text, txn_type, batch, entry_date, entry_time,
  sap_user, material_group, customer, header_text, call_no, mat_yr, order_no, supplier
`;

type Queryable = {
  query: <T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    values?: unknown[]
  ) => Promise<{ rows: T[] }>;
};

async function lookupRegisteredCallNos(
  client: Queryable,
  candidates: string[]
): Promise<Set<string>> {
  const uniq = [...new Set(candidates.map((c) => c.toUpperCase()))].filter(Boolean);
  if (!uniq.length) return new Set();
  const { rows } = await client.query<{ vtrnno: string }>(
    `SELECT vtrnno FROM calls_latest_hot WHERE UPPER(TRIM(vtrnno)) = ANY($1::text[])`,
    [uniq]
  );
  return new Set(rows.map((r) => String(r.vtrnno).trim().toUpperCase()));
}

async function writeResolvedCallNos(
  client: Queryable,
  rows: Array<{ row_key: string; plant: string; mat_doc: string | null; call_no: string | null }>
): Promise<void> {
  if (!rows.length) return;
  const inputs = rows.map((r) => ({
    plant: r.plant,
    matDoc: r.mat_doc ?? '',
    callNo: r.call_no ?? '',
  }));
  const candidates = [...new Set(inputs.flatMap((r) => extractCallNumbers(r.callNo)))];
  const registered = await lookupRegisteredCallNos(client, candidates);
  const assigned = assignResolvedCalls(inputs, registered);
  const batchSize = 1500;
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const slice = rows.slice(offset, offset + batchSize);
    const calls = assigned.slice(offset, offset + batchSize);
    await client.query(
      `
      UPDATE spare_stock_movements m
      SET resolved_call_no = v.call
      FROM unnest($1::text[], $2::text[]) AS v(row_key, call)
      WHERE m.row_key = v.row_key
      `,
      [slice.map((r) => r.row_key), calls]
    );
  }
}

/** Assign extracted, register-checked calls when any row is still unresolved. */
async function ensureResolvedCallNos(client: Queryable): Promise<void> {
  const { rows } = await client.query<{
    row_key: string;
    plant: string;
    mat_doc: string | null;
    call_no: string | null;
  }>(
    `
    SELECT row_key, plant, mat_doc, call_no
    FROM spare_stock_movements
    WHERE resolved_call_no IS NULL
    ORDER BY plant, mat_doc, material, row_key
    `
  );
  if (!rows.length) return;
  await writeResolvedCallNos(client, rows);
}

const STAGING_DDL = `
CREATE TABLE IF NOT EXISTS spare_stock_import_uploads (
  upload_id             uuid PRIMARY KEY,
  file_name             text NOT NULL,
  uploaded_by           uuid,
  skipped               integer NOT NULL DEFAULT 0,
  parsed                integer NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS spare_stock_import_staging (
  upload_id             uuid NOT NULL REFERENCES spare_stock_import_uploads(upload_id) ON DELETE CASCADE,
  seq                   integer NOT NULL,
  row_key               text NOT NULL,
  payload               jsonb NOT NULL,
  PRIMARY KEY (upload_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_spare_stock_import_staging_row_key
  ON spare_stock_import_staging (upload_id, row_key);
`;

const MVT_MAP_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS spare_stock_mvt_map (
  mvt     text PRIMARY KEY,
  kind    text NOT NULL CHECK (kind IN ('opening', 'issued', 'receipt', 'consumption')),
  effect  smallint NOT NULL CHECK (effect IN (-1, 1))
)`;

const MVT_MAP_SEED_SQL = `
INSERT INTO spare_stock_mvt_map (mvt, kind, effect) VALUES
  ('561', 'opening', 1),
  ('941', 'issued', 1),
  ('942', 'issued', 1),
  ('801', 'issued', 1),
  ('802', 'issued', 1),
  ('945', 'receipt', -1),
  ('946', 'receipt', -1),
  ('951', 'receipt', -1),
  ('952', 'receipt', -1),
  ('853', 'receipt', -1),
  ('854', 'receipt', -1),
  ('943', 'consumption', -1),
  ('944', 'consumption', -1),
  ('947', 'consumption', -1),
  ('948', 'consumption', -1),
  ('949', 'consumption', -1)
ON CONFLICT (mvt) DO UPDATE
SET kind = EXCLUDED.kind,
    effect = EXCLUDED.effect`;

/** Latest MB51 aging import, blank Storage Location only (Spare Stock source). */
const MVT_CLEAN_VIEW_DDL = `
CREATE OR REPLACE VIEW spare_stock_mvt_clean AS
SELECT
  (r.import_id::text || ':' || r.seq_order::text) AS row_key,
  r.import_id,
  r.plant,
  NULLIF(r.material_document, '') AS mat_doc,
  NULL::date AS doc_date,
  r.posting_date,
  r.material,
  r.material_description,
  r.storage_location AS location,
  r.uom,
  r.qty,
  r.amt_in_loc_cur AS lc_amount,
  r.movement_type AS mvt,
  r.movement_type_text AS mvt_text,
  ''::text AS txn_type,
  ''::text AS batch,
  NULL::date AS entry_date,
  NULL::text AS entry_time,
  ''::text AS sap_user,
  r.material_group,
  ''::text AS customer,
  ''::text AS header_text,
  NULLIF(btrim(r.item_text), '') AS call_no,
  NULL::text AS mat_yr,
  NULL::text AS order_no,
  NULLIF(r.vendor, '') AS supplier
FROM mb51_aging_rows r
WHERE r.import_id = (
  SELECT id FROM mb51_aging_imports ORDER BY imported_at DESC NULLS LAST LIMIT 1
)
  AND btrim(COALESCE(r.storage_location, '')) = ''`;

let mvtMapReady = false;

const REPLACE_CONFLICT = `ON CONFLICT (row_key) DO UPDATE SET
  import_id = EXCLUDED.import_id,
  plant = EXCLUDED.plant,
  mat_doc = EXCLUDED.mat_doc,
  doc_date = EXCLUDED.doc_date,
  posting_date = EXCLUDED.posting_date,
  material = EXCLUDED.material,
  material_description = EXCLUDED.material_description,
  location = EXCLUDED.location,
  uom = EXCLUDED.uom,
  qty = EXCLUDED.qty,
  lc_amount = EXCLUDED.lc_amount,
  mvt = EXCLUDED.mvt,
  mvt_text = EXCLUDED.mvt_text,
  txn_type = EXCLUDED.txn_type,
  batch = EXCLUDED.batch,
  entry_date = EXCLUDED.entry_date,
  entry_time = EXCLUDED.entry_time,
  sap_user = EXCLUDED.sap_user,
  material_group = EXCLUDED.material_group,
  customer = EXCLUDED.customer,
  header_text = EXCLUDED.header_text,
  call_no = EXCLUDED.call_no,
  mat_yr = EXCLUDED.mat_yr,
  order_no = EXCLUDED.order_no,
  supplier = EXCLUDED.supplier`;

function movementSelectFromPayload(rowKeySql: string, importIdPh: string): string {
  return `
    ${rowKeySql},
    ${importIdPh},
    p.payload->>'plant',
    NULLIF(p.payload->>'matDoc', ''),
    NULLIF(p.payload->>'docDate', '')::date,
    (p.payload->>'postingDate')::date,
    NULLIF(p.payload->>'material', ''),
    NULLIF(p.payload->>'materialDescription', ''),
    NULLIF(p.payload->>'location', ''),
    NULLIF(p.payload->>'uom', ''),
    COALESCE((p.payload->>'qty')::numeric, 0),
    (p.payload->>'lcAmount')::numeric,
    p.payload->>'mvt',
    NULLIF(p.payload->>'mvtText', ''),
    p.payload->>'txnType',
    NULLIF(p.payload->>'batch', ''),
    NULLIF(p.payload->>'entryDate', '')::date,
    NULLIF(p.payload->>'entryTime', ''),
    NULLIF(p.payload->>'sapUser', ''),
    NULLIF(p.payload->>'materialGroup', ''),
    NULLIF(p.payload->>'customer', ''),
    NULLIF(p.payload->>'headerText', ''),
    NULLIF(p.payload->>'callNo', ''),
    NULLIF(p.payload->>'matYr', ''),
    NULLIF(p.payload->>'orderNo', ''),
    NULLIF(p.payload->>'supplier', '')
  `;
}

function dupPreviewFromPayload(payload: Record<string, unknown>, copies: number): SpareStockDupPreviewRow {
  return {
    plant: String(payload.plant ?? ''),
    postingDate: String(payload.postingDate ?? ''),
    matDoc: String(payload.matDoc ?? ''),
    material: String(payload.material ?? ''),
    materialDescription: String(payload.materialDescription ?? ''),
    qty: Number(payload.qty) || 0,
    mvt: String(payload.mvt ?? ''),
    supplier: String(payload.supplier ?? ''),
    callNo: String(payload.callNo ?? ''),
    copies,
  };
}

function sanitizeParsedRow(r: SpareStockParsedRow): SpareStockParsedRow {
  return {
    ...r,
    materialDescription: cellText(r.materialDescription),
    location: cellText(r.location),
    uom: cellText(r.uom),
    mvtText: cellText(r.mvtText),
    batch: cellText(r.batch),
    entryTime: cellText(r.entryTime),
    sapUser: cellText(r.sapUser),
    materialGroup: cellText(r.materialGroup),
    customer: cellText(r.customer),
    headerText: cellText(r.headerText),
    callNo: cellText(r.callNo),
    orderNo: cellText(r.orderNo),
    supplier: cellText(r.supplier),
  };
}

async function ensureStaging(client: Queryable): Promise<void> {
  for (const sql of STAGING_DDL.split(';').map((s) => s.trim()).filter(Boolean)) {
    await client.query(sql);
  }
}

async function ensureMvtMap(client: Queryable): Promise<void> {
  if (mvtMapReady) return;
  // No ALTER TABLE / CREATE INDEX here — those lock mb51_aging_rows against live SELECTs
  // (lock timeout on every cold ensure). Column + idx_mb51_aging_rows_spare_blank_sloc
  // live in schema SQL / one-shot ops, not the request path.
  await client.query(MVT_MAP_TABLE_DDL);
  await client.query(MVT_MAP_SEED_SQL);

  const typ = await client.query<{ typ: string | null }>(`
    SELECT format_type(a.atttypid, a.atttypmod) AS typ
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'spare_stock_mvt_clean'
      AND a.attname = 'import_id'
      AND a.attnum > 0
      AND NOT a.attisdropped
    LIMIT 1
  `);
  const existing = typ.rows[0]?.typ ?? null;
  if (existing === 'uuid') {
    // View already correct — do not CREATE OR REPLACE (AccessExclusiveLock vs long SELECTs).
    mvtMapReady = true;
    return;
  }
  if (existing === 'bigint') {
    await client.query(`DROP VIEW IF EXISTS spare_stock_mvt_clean`);
  }
  try {
    await client.query(MVT_CLEAN_VIEW_DDL);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === '42P16') {
      await client.query(`DROP VIEW IF EXISTS spare_stock_mvt_clean`);
      await client.query(MVT_CLEAN_VIEW_DDL);
    } else if (code === '42P07' || code === '23505') {
      /* concurrent create won */
    } else {
      throw err;
    }
  }
  mvtMapReady = true;
}

/**
 * Daily buckets must already exist (schema SQL / scripts/ops/rebuild-spare-stock-daily.ts).
 * No CREATE/ALTER/INDEX on the request path — that locks and 55P03's against live SELECTs.
 */
async function countPlantMaterialGroups(
  client: Queryable,
  importId: string
): Promise<number> {
  const { rows } = await client.query<{ n: string }>(
    `
    SELECT COUNT(*)::text AS n
    FROM (
      SELECT 1
      FROM spare_stock_mvt_daily stock
      WHERE stock.import_id = $1::uuid
        ${STOCK_EXCLUDE_DEFECTIVE}
      GROUP BY plant, material
    ) t
    `,
    [importId]
  );
  return Number(rows[0]?.n) || 0;
}

async function ensureSpareStockDaily(
  client: Queryable
): Promise<{ importId: string; movementCount: number; plantMaterialCount: number }> {
  const latest = await client.query<{ id: string }>(
    `SELECT id::text AS id FROM mb51_aging_imports ORDER BY imported_at DESC NULLS LAST LIMIT 1`
  );
  const importId = latest.rows[0]?.id;
  if (!importId) return { importId: '', movementCount: 0, plantMaterialCount: 0 };
  if (dailyReady?.importId === importId) {
    setAggProgress({
      status: 'ready',
      importId,
      done: 1,
      total: 1,
      percent: 100,
      label: 'Aggregate ready',
    });
    return dailyReady;
  }

  let meta: { rows: Array<{ movement_count: string }> };
  try {
    meta = await client.query<{ movement_count: string }>(
      `SELECT movement_count::text AS movement_count
       FROM spare_stock_agg_meta WHERE import_id = $1::uuid`,
      [importId]
    );
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === '42P01') {
      throw new Error(
        'Spare stock daily aggregate is missing. Run: npx tsx scripts/ops/rebuild-spare-stock-daily.ts'
      );
    }
    throw err;
  }

  if (meta.rows[0]) {
    // Trust meta — do not SUM/COUNT the whole daily table on every cold process boot.
    const movementCount = Number(meta.rows[0].movement_count) || 0;
    dailyReady = {
      importId,
      movementCount,
      plantMaterialCount: 0, // filled in parallel with summary queries
    };
    setAggProgress({
      status: 'ready',
      importId,
      done: 1,
      total: 1,
      percent: 100,
      label: 'Aggregate ready',
    });
    return dailyReady;
  }

  setAggProgress({
    status: 'running',
    importId,
    done: 0,
    total: 1,
    percent: 0,
    label: 'Waiting for rebuild lock…',
  });

  // Serialize rebuilds across concurrent summary/rows.
  await client.query(`SELECT pg_advisory_lock(87231501)`);
  try {
    const again = await client.query<{ n: string }>(
      `SELECT COALESCE(SUM(line_count), 0)::text AS n
       FROM spare_stock_mvt_daily WHERE import_id = $1::uuid`,
      [importId]
    );
    const againLines = Number(again.rows[0]?.n) || 0;
    if (againLines > 0) {
      await client.query(
        `INSERT INTO spare_stock_agg_meta (import_id, movement_count)
         VALUES ($1::uuid, $2)
         ON CONFLICT (import_id) DO UPDATE SET movement_count = EXCLUDED.movement_count`,
        [importId, againLines]
      );
      const plantMaterialCount = await countPlantMaterialGroups(client, importId);
      dailyReady = { importId, movementCount: againLines, plantMaterialCount };
      setAggProgress({
        status: 'ready',
        importId,
        done: 1,
        total: 1,
        percent: 100,
        label: 'Aggregate ready',
      });
      return dailyReady;
    }

    const plants = await client.query<{ plant: string }>(
      `
      SELECT DISTINCT r.plant
      FROM mb51_aging_rows r
      INNER JOIN spare_stock_mvt_map map ON map.mvt = r.movement_type
      WHERE r.import_id = $1::uuid
        AND BTRIM(COALESCE(r.storage_location, '')) = ''
        AND r.material IS DISTINCT FROM '${DEFECTIVE_COMPRESSOR_MATERIAL}'
        AND r.plant IS NOT NULL AND r.plant <> ''
      ORDER BY r.plant
      `,
      [importId]
    );
    const plantList = plants.rows.map((r) => r.plant);
    setAggProgress({
      status: 'running',
      importId,
      done: 0,
      total: Math.max(plantList.length, 1),
      percent: 0,
      label: `Building aggregate (0 / ${plantList.length} plants)…`,
    });

    await client.query(`DELETE FROM spare_stock_mvt_daily`);
    await client.query(`DELETE FROM spare_stock_agg_meta`);

    // effect not in PK — aggregate with MAX(effect) so one kind cannot emit two PK rows.
    const insertSql = `
      INSERT INTO spare_stock_mvt_daily (
        import_id, plant, supplier, material, material_description, uom,
        posting_date, kind, effect, qty, line_count
      )
      SELECT
        r.import_id,
        r.plant,
        COALESCE(NULLIF(BTRIM(r.vendor), ''), ''),
        r.material,
        MIN(r.material_description),
        COALESCE(NULLIF(BTRIM(r.uom), ''), ''),
        r.posting_date,
        map.kind,
        MAX(map.effect),
        SUM(ABS(r.qty)),
        COUNT(*)::bigint
      FROM mb51_aging_rows r
      INNER JOIN spare_stock_mvt_map map ON map.mvt = r.movement_type
      WHERE r.import_id = $1::uuid
        AND r.plant = $2
        AND BTRIM(COALESCE(r.storage_location, '')) = ''
        AND r.material IS DISTINCT FROM '${DEFECTIVE_COMPRESSOR_MATERIAL}'
        AND r.material IS NOT NULL AND r.material <> ''
        AND r.posting_date IS NOT NULL
      GROUP BY
        r.import_id,
        r.plant,
        COALESCE(NULLIF(BTRIM(r.vendor), ''), ''),
        r.material,
        COALESCE(NULLIF(BTRIM(r.uom), ''), ''),
        r.posting_date,
        map.kind
      ON CONFLICT (import_id, plant, supplier, material, uom, posting_date, kind) DO UPDATE SET
        qty = spare_stock_mvt_daily.qty + EXCLUDED.qty,
        line_count = spare_stock_mvt_daily.line_count + EXCLUDED.line_count,
        effect = EXCLUDED.effect,
        material_description = COALESCE(EXCLUDED.material_description, spare_stock_mvt_daily.material_description)
    `;

    for (let i = 0; i < plantList.length; i++) {
      const plant = plantList[i]!;
      await client.query(insertSql, [importId, plant]);
      setAggProgress({
        status: 'running',
        importId,
        done: i + 1,
        total: plantList.length,
        label: `Building aggregate (${i + 1} / ${plantList.length} plants) · ${plant}`,
      });
    }

    const counted = await client.query<{ n: string }>(
      `SELECT COALESCE(SUM(line_count), 0)::text AS n FROM spare_stock_mvt_daily WHERE import_id = $1::uuid`,
      [importId]
    );
    const movementCount = Number(counted.rows[0]?.n) || 0;
    await client.query(
      `INSERT INTO spare_stock_agg_meta (import_id, movement_count) VALUES ($1::uuid, $2)`,
      [importId, movementCount]
    );
    const plantMaterialCount = await countPlantMaterialGroups(client, importId);
    dailyReady = { importId, movementCount, plantMaterialCount };
    unmappedCache = null;
    optionsCache = null;
    setAggProgress({
      status: 'ready',
      importId,
      done: plantList.length,
      total: Math.max(plantList.length, 1),
      percent: 100,
      label: `Aggregate ready · ${movementCount.toLocaleString()} movements`,
    });
    return dailyReady;
  } catch (err) {
    setAggProgress({
      status: 'error',
      label: err instanceof Error ? err.message : 'Aggregate rebuild failed',
    });
    throw err;
  } finally {
    await client.query(`SELECT pg_advisory_unlock(87231501)`);
  }
}

export async function purgeStaleSpareStockStaging(): Promise<void> {
  await withAppClient(async (client) => {
    await ensureStaging(client);
    await client.query(
      `DELETE FROM spare_stock_import_uploads WHERE created_at < now() - interval '24 hours'`
    );
  });
}

export async function abortSpareStockStaging(uploadId: string): Promise<void> {
  await withAppClient(async (client) => {
    await ensureStaging(client);
    await client.query(`DELETE FROM spare_stock_import_uploads WHERE upload_id = $1`, [uploadId]);
  });
}

export async function deleteExcludedSpareStockPlants(): Promise<number> {
  return withAppClient(
    async (client) => {
      const res = await client.query(
        `DELETE FROM spare_stock_movements WHERE plant = ANY($1::text[])`,
        [[...SPARE_STOCK_EXCLUDED_PLANTS]]
      );
      return res.rowCount ?? 0;
    },
    { statementTimeoutMs: appDatabaseBulkStatementTimeoutMs() }
  );
}

export async function insertSpareStockStagingRows(params: {
  uploadId: string;
  fileName: string;
  uploadedBy: string | null;
  rows: SpareStockParsedRow[];
  skippedDelta: number;
}): Promise<{ parsed: number; skipped: number }> {
  const { uploadId, fileName, uploadedBy, rows, skippedDelta } = params;
  const kept = rows.filter((r) => !isSpareStockPlantExcluded(r.plant)).map(sanitizeParsedRow);
  const extraSkip = rows.length - kept.length;
  return withAppClient(async (client) => {
    await ensureStaging(client);
    await client.query(
      `
      INSERT INTO spare_stock_import_uploads (upload_id, file_name, uploaded_by, skipped, parsed)
      VALUES ($1, $2, $3, 0, 0)
      ON CONFLICT (upload_id) DO NOTHING
      `,
      [uploadId, fileName, uploadedBy]
    );

    const { rows: maxRows } = await client.query<{ n: string }>(
      `SELECT COALESCE(MAX(seq), 0)::text AS n FROM spare_stock_import_staging WHERE upload_id = $1`,
      [uploadId]
    );
    let seq = Number(maxRows[0]?.n) || 0;
    if (kept.length) {
      const values: unknown[] = [];
      const placeholders: string[] = [];
      let i = 1;
      for (const r of kept) {
        seq += 1;
        placeholders.push(`($${i++}::uuid, $${i++}::int, $${i++}::text, $${i++}::jsonb)`);
        values.push(uploadId, seq, r.rowKey, JSON.stringify(r));
      }
      await client.query(
        `
        INSERT INTO spare_stock_import_staging (upload_id, seq, row_key, payload)
        VALUES ${placeholders.join(',')}
        `,
        values
      );
    }

    const { rows: totals } = await client.query<{ parsed: string; skipped: string }>(
      `
      UPDATE spare_stock_import_uploads
      SET parsed = parsed + $2, skipped = skipped + $3
      WHERE upload_id = $1
      RETURNING parsed::text, skipped::text
      `,
      [uploadId, kept.length, skippedDelta + extraSkip]
    );
    return {
      parsed: Number(totals[0]?.parsed) || 0,
      skipped: Number(totals[0]?.skipped) || 0,
    };
  });
}

export async function previewSpareStockStaging(uploadId: string): Promise<SpareStockImportPreview> {
  return withAppClient(async (client) => {
    await ensureStaging(client);
    const { rows: sessions } = await client.query<{
      file_name: string;
      parsed: number;
      skipped: number;
    }>(
      `SELECT file_name, parsed, skipped FROM spare_stock_import_uploads WHERE upload_id = $1`,
      [uploadId]
    );
    const session = sessions[0];
    if (!session) throw new Error('Upload session expired. Parse the file again.');

    // Session already loaded on this client; fan-out uses separate clients (pg one-query-per-client).
    const [extraRes, inFileRes, inDbCountRes, inDbSampleRes, distinctRes] = await parallelAppClients([
      (c) =>
        c.query<{ extra: string }>(
          `
        SELECT (COUNT(*) - COUNT(DISTINCT row_key))::text AS extra
        FROM spare_stock_import_staging
        WHERE upload_id = $1
        `,
          [uploadId]
        ),
      (c) =>
        c.query<{ copies: string; payload: Record<string, unknown> }>(
          `
        SELECT COUNT(*)::text AS copies, (array_agg(payload ORDER BY seq))[1] AS payload
        FROM spare_stock_import_staging
        WHERE upload_id = $1
        GROUP BY row_key
        HAVING COUNT(*) > 1
        ORDER BY COUNT(*) DESC
        LIMIT 40
        `,
          [uploadId]
        ),
      (c) =>
        c.query<{ n: string }>(
          `
        SELECT COUNT(DISTINCT s.row_key)::text AS n
        FROM spare_stock_import_staging s
        JOIN spare_stock_movements m ON m.row_key = s.row_key
        WHERE s.upload_id = $1
        `,
          [uploadId]
        ),
      (c) =>
        c.query<{ copies: string; payload: Record<string, unknown> }>(
          `
        SELECT 1::text AS copies, s.payload
        FROM spare_stock_import_staging s
        JOIN spare_stock_movements m ON m.row_key = s.row_key
        WHERE s.upload_id = $1
        ORDER BY s.seq
        LIMIT 40
        `,
          [uploadId]
        ),
      (c) =>
        c.query<{ n: string }>(
          `
        SELECT COUNT(DISTINCT row_key)::text AS n
        FROM spare_stock_import_staging
        WHERE upload_id = $1
        `,
          [uploadId]
        ),
    ]);

    const extraCount = Number(extraRes.rows[0]?.extra) || 0;
    const inDbCount = Number(inDbCountRes.rows[0]?.n) || 0;
    const distinct = Number(distinctRes.rows[0]?.n) || 0;

    return {
      kind: 'preview',
      fileName: session.file_name,
      parsed: Number(session.parsed) || 0,
      skipped: Number(session.skipped) || 0,
      newCount: distinct - inDbCount,
      inFile: {
        extraCount,
        groups: inFileRes.rows.map((r) => dupPreviewFromPayload(r.payload, Number(r.copies) || 0)),
      },
      inDb: {
        count: inDbCount,
        groups: inDbSampleRes.rows.map((r) => dupPreviewFromPayload(r.payload, 1)),
      },
    };
  });
}

export async function importSpareStockFromStaging(params: {
  uploadId: string;
  uploadedBy: string | null;
  inFileDupes: SpareStockInFileDupesChoice;
  dbDupes: SpareStockDbDupesChoice;
}): Promise<SpareStockImportResponse> {
  const { uploadId, uploadedBy, inFileDupes, dbDupes } = params;

  return withAppClient(async (client) => {
    await ensureStaging(client);
    await client.query('BEGIN');
    try {
      const { rows: sessions } = await client.query<{
        file_name: string;
        parsed: number;
        skipped: number;
      }>(
        `SELECT file_name, parsed, skipped FROM spare_stock_import_uploads WHERE upload_id = $1 FOR UPDATE`,
        [uploadId]
      );
      const session = sessions[0];
      if (!session) throw new Error('Upload session expired. Parse the file again.');

      const { rows: stats } = await client.query<{ extras: string; db_hits: string; max_seq: string }>(
        `
        WITH firsts AS (
          SELECT DISTINCT ON (row_key) row_key
          FROM spare_stock_import_staging
          WHERE upload_id = $1
          ORDER BY row_key, seq
        )
        SELECT
          (SELECT (COUNT(*) - COUNT(DISTINCT row_key))::text FROM spare_stock_import_staging WHERE upload_id = $1) AS extras,
          (
            SELECT COUNT(*)::text FROM firsts f
            JOIN spare_stock_movements m ON m.row_key = f.row_key
          ) AS db_hits,
          (SELECT COALESCE(MAX(seq), 0)::text FROM spare_stock_import_staging WHERE upload_id = $1) AS max_seq
        `,
        [uploadId]
      );
      const extras = Number(stats[0]?.extras) || 0;
      const dbHits = Number(stats[0]?.db_hits) || 0;
      const maxSeq = Number(stats[0]?.max_seq) || 0;

      const ins = await client.query<{ id: string }>(
        `
        INSERT INTO spare_stock_imports (file_name, uploaded_by, parsed, inserted, duplicates, skipped)
        VALUES ($1, $2, $3, 0, 0, $4)
        RETURNING id
        `,
        [session.file_name, uploadedBy, session.parsed, session.skipped]
      );
      const importId = ins.rows[0]?.id;
      if (!importId) throw new Error('Failed to create import row');

      const seqChunk = 2500;
      const firstsWhere = `
        p.seq = (
          SELECT MIN(s2.seq) FROM spare_stock_import_staging s2
          WHERE s2.upload_id = p.upload_id AND s2.row_key = p.row_key
        )
      `;

      async function insertSeqRange(
        whereSql: string,
        rowKeySql: string,
        conflictSql: string
      ): Promise<number> {
        let n = 0;
        for (let lo = 1; lo <= maxSeq; lo += seqChunk) {
          const hi = lo + seqChunk - 1;
          const res = await client.query(
            `
            INSERT INTO spare_stock_movements (${INSERT_COLS})
            SELECT ${movementSelectFromPayload(rowKeySql, '$2')}
            FROM spare_stock_import_staging p
            WHERE p.upload_id = $1 AND p.seq BETWEEN $3 AND $4
              AND ${whereSql}
            ${conflictSql}
            `,
            [uploadId, importId, lo, hi]
          );
          n += res.rowCount ?? 0;
        }
        return n;
      }

      const insertedNew = await insertSeqRange(
        `${firstsWhere} AND NOT EXISTS (SELECT 1 FROM spare_stock_movements m WHERE m.row_key = p.row_key)`,
        'p.row_key',
        'ON CONFLICT (row_key) DO NOTHING'
      );

      let extraInserted = 0;
      if (inFileDupes === 'import') {
        extraInserted = await insertSeqRange(
          `NOT (${firstsWhere})`,
          `p.row_key || '#' || (
            1 + (
              SELECT COUNT(*) FROM spare_stock_import_staging s3
              WHERE s3.upload_id = p.upload_id AND s3.row_key = p.row_key AND s3.seq < p.seq
            )
          )::text`,
          'ON CONFLICT (row_key) DO NOTHING'
        );
      }

      let replaced = 0;
      if (dbDupes === 'replace') {
        replaced = await insertSeqRange(
          `${firstsWhere} AND EXISTS (SELECT 1 FROM spare_stock_movements m WHERE m.row_key = p.row_key)`,
          'p.row_key',
          REPLACE_CONFLICT
        );
      }

      let kept = 0;
      if (dbDupes === 'keep') {
        kept = await insertSeqRange(
          `${firstsWhere} AND EXISTS (SELECT 1 FROM spare_stock_movements m WHERE m.row_key = p.row_key)`,
          `p.row_key || '#2'`,
          'ON CONFLICT (row_key) DO NOTHING'
        );
      }

      await ensureResolvedCallNos(client);
      const dbSkipped = dbDupes === 'skip' ? dbHits : 0;
      const inFileImported = inFileDupes === 'import' ? extraInserted : 0;
      const duplicates = (inFileDupes === 'skip' ? extras : 0) + dbSkipped;
      const inserted = insertedNew + extraInserted + replaced + kept;

      await client.query(
        `
        UPDATE spare_stock_imports
        SET inserted = $2, duplicates = $3
        WHERE id = $1
        `,
        [importId, inserted, duplicates]
      );
      await client.query(`DELETE FROM spare_stock_import_uploads WHERE upload_id = $1`, [uploadId]);
      await client.query('COMMIT');
      return {
        kind: 'imported',
        parsed: Number(session.parsed) || 0,
        inserted,
        duplicates,
        skipped: Number(session.skipped) || 0,
        fileName: session.file_name,
        inFileImported,
        dbSkipped,
        dbReplaced: replaced,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }, { statementTimeoutMs: appDatabaseBulkStatementTimeoutMs() });
}

function mapLastImport(r: {
  file_name: string;
  parsed: number;
  inserted: number;
  duplicates: number;
  skipped: number;
  imported_at: Date;
} | undefined): SpareStockLastImport | null {
  if (!r) return null;
  return {
    fileName: r.file_name,
    parsed: Number(r.parsed) || 0,
    inserted: Number(r.inserted) || 0,
    duplicates: Number(r.duplicates) || 0,
    skipped: Number(r.skipped) || 0,
    importedAt: r.imported_at.toISOString(),
  };
}

/** Options are tiny; scanning 2M clean rows every page open is not. Cache per latest import. */
let optionsCache: {
  key: string;
  value: SpareStockOptionsResponse;
} | null = null;

export async function fetchSpareStockOptions(
  allowedPlants: string[] | null
): Promise<SpareStockOptionsResponse> {
  const restrict = allowedPlants != null;
  const plantFilter = restrict ? 'AND r.plant = ANY($2::text[])' : '';

  return withAppClient(
    async (client) => {
      await ensureMvtMap(client);

      const latest = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM mb51_aging_imports ORDER BY imported_at DESC NULLS LAST LIMIT 1`
      );
      const importId = latest.rows[0]?.id ?? '';
      const cacheKey = `${importId}|${restrict ? (allowedPlants ?? []).join(',') : '*'}`;
      if (optionsCache?.key === cacheKey) return optionsCache.value;

      // Bound import_id as $1 so the blank-SLOC partial index can be used — no full CTE dump.
      const params: unknown[] = restrict ? [importId, allowedPlants] : [importId];
      const baseWhere = `
        r.import_id = $1::uuid
        AND btrim(COALESCE(r.storage_location, '')) = ''
        ${plantFilter}
      `;

      const plants = await client.query<{ plant: string }>(
        `
        SELECT DISTINCT r.plant
        FROM mb51_aging_rows r
        WHERE ${baseWhere}
          AND r.plant IS NOT NULL AND r.plant <> ''
        ORDER BY r.plant
        `,
        params
      );
      const suppliers = await client.query<{ supplier: string }>(
        `
        SELECT DISTINCT r.vendor AS supplier
        FROM mb51_aging_rows r
        WHERE ${baseWhere}
          AND r.vendor IS NOT NULL AND r.vendor <> ''
        ORDER BY r.vendor
        `,
        params
      );
      const materials = await client.query<{
        material: string;
        material_description: string | null;
      }>(
        `
        SELECT r.material, MIN(r.material_description) AS material_description
        FROM mb51_aging_rows r
        WHERE ${baseWhere}
          AND r.material IS NOT NULL AND r.material <> ''
        GROUP BY r.material
        ORDER BY r.material
        `,
        params
      );
      const uoms = await client.query<{ uom: string }>(
        `
        SELECT DISTINCT r.uom
        FROM mb51_aging_rows r
        WHERE ${baseWhere}
          AND r.uom IS NOT NULL AND btrim(r.uom) <> ''
        ORDER BY r.uom
        `,
        params
      );

      const plantCodes = plants.rows.map((r) => r.plant);
      const supplierCodes = suppliers.rows.map((r) => r.supplier);
      const [plantLabels, supplierLabels] = await Promise.all([
        spareStockPlantLabels(plantCodes),
        spareStockSupplierLabels(supplierCodes),
      ]);

      const value: SpareStockOptionsResponse = {
        plants: plantCodes.map((p) => ({ value: p, label: plantLabels.get(p) ?? p })),
        suppliers: supplierCodes.map((s) => ({
          value: s,
          label: supplierLabels.get(s) ?? s,
        })),
        materials: materials.rows.map((r) => ({
          value: r.material,
          label: r.material_description
            ? `${r.material} — ${r.material_description}`
            : r.material,
        })),
        uoms: uoms.rows.map((r) => r.uom),
      };
      optionsCache = { key: cacheKey, value };
      return value;
    },
    { statementTimeoutMs: appDatabaseBulkStatementTimeoutMs() }
  );
}

export async function fetchSpareStockSummary(
  filters: SpareStockDashFilters & { balancePage?: number; balancePageSize?: number }
): Promise<SpareStockSummaryResponse> {
  // $1/$2 dates, $3 import_id, $4+ scope filters — scan daily buckets, not 2M raw lines.
  const scope = buildScopeWhere(filters, 4);
  const kpi = bindKpiSql(KPI_SELECT, 1);
  const balancePage = Math.max(1, filters.balancePage ?? 1);
  const balancePageSize = Math.min(200, Math.max(1, filters.balancePageSize ?? 50));
  const balanceOffset = (balancePage - 1) * balancePageSize;
  const limitPh = `$${scope.next}`;
  const offsetPh = `$${scope.next + 1}`;
  const bulkOpts = { statementTimeoutMs: appDatabaseBulkStatementTimeoutMs() };

  const { importId, movementCount } = await withAppClient(async (client) => {
    await ensureMvtMap(client);
    return ensureSpareStockDaily(client);
  }, bulkOpts);

  setAggProgress({
    status: 'running',
    importId,
    done: 0,
    total: 5,
    percent: 0,
    label: 'Computing stock totals…',
  });

  const kpiValues = [filters.startDate, filters.endDate, importId, ...scope.values];
  const plantMatValues = [...kpiValues, balancePageSize, balanceOffset];
  const stockWhere = `
    WHERE stock.import_id = $3::uuid
      AND ${scope.sql}
      ${STOCK_EXCLUDE_DEFECTIVE}
  `;

  type KpiRow = {
    opening: string;
    received: string;
    issued: string;
    consumption: string;
  };

  // Parallel pool clients — All Time used to run these 5 serially (~1 min).
  const [kpiRes, topRes, plantMatRes, branchRes, franchiseeRes, lastRes, plantMaterialCount] =
    await parallelAppClients(
      [
        (client) =>
          client.query<KpiRow>(
            `SELECT ${kpi.sql} ${STOCK_FROM} ${stockWhere}`,
            kpiValues
          ),
        (client) =>
          client.query<{
            material: string;
            material_description: string | null;
            qty: string;
          }>(
            `
            SELECT material, MIN(material_description) AS material_description, SUM(ABS(qty)) AS qty
            ${STOCK_FROM}
            ${stockWhere}
              AND kind = 'consumption'
              AND posting_date BETWEEN $1 AND $2
            GROUP BY material
            ORDER BY SUM(ABS(qty)) DESC
            LIMIT 20
            `,
            kpiValues
          ),
        (client) =>
          client.query<
            {
              plant: string;
              material: string;
              material_description: string | null;
              uom: string | null;
            } & KpiRow
          >(
            `
            SELECT plant, material,
                   MIN(material_description) AS material_description,
                   MIN(NULLIF(TRIM(uom), '')) AS uom,
                   ${kpi.sql}
            ${STOCK_FROM}
            ${stockWhere}
            GROUP BY plant, material
            ORDER BY plant, material
            LIMIT ${limitPh} OFFSET ${offsetPh}
            `,
            plantMatValues
          ),
        (client) =>
          client.query<{ plant: string } & KpiRow>(
            `
            SELECT plant, ${kpi.sql}
            ${STOCK_FROM}
            ${stockWhere}
            GROUP BY plant
            ORDER BY plant
            `,
            kpiValues
          ),
        (client) =>
          client.query<{ supplier: string } & KpiRow>(
            `
            SELECT COALESCE(NULLIF(supplier, ''), '(blank)') AS supplier, ${kpi.sql}
            ${STOCK_FROM}
            ${stockWhere}
            GROUP BY COALESCE(NULLIF(supplier, ''), '(blank)')
            ORDER BY 1
            `,
            kpiValues
          ),
        (client) =>
          client.query<{
            file_name: string;
            parsed: number;
            inserted: number;
            duplicates: number;
            skipped: number;
            imported_at: Date;
          }>(
            `
            SELECT
              file_name,
              row_count AS parsed,
              row_count AS inserted,
              0 AS duplicates,
              0 AS skipped,
              imported_at
            FROM mb51_aging_imports
            ORDER BY imported_at DESC NULLS LAST
            LIMIT 1
            `
          ),
        (client) =>
          dailyReady?.importId === importId && dailyReady.plantMaterialCount > 0
            ? Promise.resolve(dailyReady.plantMaterialCount)
            : countPlantMaterialGroups(client, importId),
      ],
      bulkOpts
    );

  if (dailyReady?.importId === importId) {
    dailyReady = { ...dailyReady, plantMaterialCount };
  }
  setAggProgress({
    status: 'ready',
    importId,
    done: 5,
    total: 5,
    percent: 100,
    label: 'Ready',
  });

  const mappedMovementCount = movementCount;

  const mapBreakdown = (
    key: string,
    label: string,
    row: { opening?: unknown; received?: unknown; issued?: unknown; consumption?: unknown }
  ): SpareStockBreakdownRow => ({
    key,
    label,
    ...toKpis(row),
  });

  const plantCodes = [
    ...new Set([
      ...branchRes.rows.map((r) => r.plant),
      ...plantMatRes.rows.map((r) => r.plant),
    ]),
  ];
  const supplierCodes = franchiseeRes.rows
    .map((r) => r.supplier)
    .filter((s) => s && s !== '(blank)');
  const [plantLabels, supplierLabels] = await Promise.all([
    spareStockPlantLabels(plantCodes),
    spareStockSupplierLabels(supplierCodes),
  ]);

  return {
    kpis: toKpis(kpiRes.rows[0] ?? {}),
    topConsumption: topRes.rows.map(
      (r): SpareStockPartRow => ({
        material: r.material,
        materialDescription: r.material_description ?? '',
        qty: num(r.qty),
      })
    ),
    byPlantMaterial: plantMatRes.rows.map((r): SpareStockPlantMaterialRow => {
      const kpis = toKpis(r);
      const plantLabel = plantLabels.get(r.plant) ?? r.plant;
      return {
        key: `${r.plant}|${r.material}`,
        plant: r.plant,
        plantLabel,
        material: r.material,
        materialDescription: r.material_description ?? '',
        uom: r.uom ?? '',
        ...kpis,
      };
    }),
    byPlantMaterialTotal: plantMaterialCount || plantMatRes.rows.length,
    balancePage,
    balancePageSize,
    byBranch: branchRes.rows.map((r) => mapBreakdown(r.plant, plantLabels.get(r.plant) ?? r.plant, r)),
    byFranchisee: franchiseeRes.rows.map((r) =>
      mapBreakdown(r.supplier, supplierLabels.get(r.supplier) ?? r.supplier, r)
    ),
    lastImport: mapLastImport(lastRes.rows[0]),
    mappedMovementCount,
  };
}

export async function fetchSpareStockUnmapped(
  allowedPlants: string[] | null
): Promise<SpareStockUnmappedMvt[]> {
  return withAppClient(
    async (client) => {
      await ensureMvtMap(client);
      const latest = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM mb51_aging_imports ORDER BY imported_at DESC NULLS LAST LIMIT 1`
      );
      const importId = latest.rows[0]?.id ?? '';
      const cacheKey = `${importId}|${allowedPlants == null ? '*' : allowedPlants.join(',')}`;
      if (unmappedCache?.importId === cacheKey) return unmappedCache.rows;

      const values: unknown[] = [importId];
      let plantFilter = '';
      if (allowedPlants != null) {
        values.push(allowedPlants);
        plantFilter = `AND r.plant = ANY($2::text[])`;
      }
      // Distinct MvTs first (cheap-ish), then anti-join map — avoids hashing 2M rows in one GROUP BY.
      const { rows } = await client.query<{
        mvt: string;
        mvt_text: string | null;
        n: string;
      }>(
        `
        SELECT u.mvt,
               MIN(NULLIF(TRIM(u.mvt_text), '')) AS mvt_text,
               SUM(u.n)::text AS n
        FROM (
          SELECT r.movement_type AS mvt,
                 r.movement_type_text AS mvt_text,
                 COUNT(*)::bigint AS n
          FROM mb51_aging_rows r
          WHERE r.import_id = $1::uuid
            AND BTRIM(COALESCE(r.storage_location, '')) = ''
            ${plantFilter}
          GROUP BY r.movement_type, r.movement_type_text
        ) u
        LEFT JOIN spare_stock_mvt_map map ON map.mvt = u.mvt
        WHERE map.mvt IS NULL
        GROUP BY u.mvt
        ORDER BY SUM(u.n) DESC, u.mvt
        `,
        values
      );
      const mapped = rows.map(
        (r): SpareStockUnmappedMvt => ({
          mvt: r.mvt,
          mvtText: r.mvt_text ?? '',
          count: Number(r.n) || 0,
        })
      );
      unmappedCache = { importId: cacheKey, rows: mapped };
      return mapped;
    },
    { statementTimeoutMs: 60_000 }
  );
}

export async function fetchSpareStockRows(
  filters: SpareStockDashFilters & { page: number; pageSize: number }
): Promise<SpareStockRowsResponse> {
  // $1/$2 dates, $3 import_id, $4+ scope, then limit/offset.
  const scope = buildScopeWhere(filters, 4);
  const offset = (filters.page - 1) * filters.pageSize;
  const limitPh = `$${scope.next}`;
  const offsetPh = `$${scope.next + 1}`;

  return withAppClient(
    async (client) => {
      await ensureMvtMap(client);
      const { importId } = await ensureSpareStockDaily(client);
      const baseValues = [filters.startDate, filters.endDate, importId, ...scope.values];
      const pageValues = [...baseValues, filters.pageSize, offset];

      const rawWhere = `
        r.import_id = $3::uuid
        AND BTRIM(COALESCE(r.storage_location, '')) = ''
        AND r.posting_date BETWEEN $1 AND $2
        AND ${scope.sql
          .replace(/\bplant\b/g, 'r.plant')
          .replace(/\bsupplier\b/g, "COALESCE(NULLIF(BTRIM(r.vendor), ''), '')")
          .replace(/\bmaterial\b/g, 'r.material')
          .replace(/\buom\b/g, 'r.uom')}
      `;

      // line_count on daily buckets — avoids COUNT(*) over 2M raw rows for All Time.
      const countRes = await client.query<{ n: string }>(
        `
        SELECT COALESCE(SUM(line_count), 0)::text AS n
        ${STOCK_FROM}
        WHERE stock.import_id = $3::uuid
          AND stock.posting_date BETWEEN $1 AND $2
          AND ${scope.sql}
          ${STOCK_EXCLUDE_DEFECTIVE}
        `,
        baseValues
      );
      const total = Number(countRes.rows[0]?.n) || 0;

      const { rows } = await client.query<{
        plant: string;
        posting_date: Date;
        mat_doc: string | null;
        material: string | null;
        material_description: string | null;
        uom: string | null;
        qty: string;
        mvt: string;
        txn_type: string;
        supplier: string | null;
        call_no: string | null;
      }>(
        `
        SELECT r.plant, r.posting_date, NULLIF(r.material_document, '') AS mat_doc,
               r.material, r.material_description, r.uom, r.qty,
               r.movement_type AS mvt, map.kind AS txn_type,
               NULLIF(BTRIM(r.vendor), '') AS supplier,
               NULLIF(BTRIM(r.item_text), '') AS call_no
        FROM mb51_aging_rows r
        INNER JOIN spare_stock_mvt_map map ON map.mvt = r.movement_type
        WHERE ${rawWhere}
          AND r.material IS DISTINCT FROM '${DEFECTIVE_COMPRESSOR_MATERIAL}'
        ORDER BY r.posting_date DESC, r.material_document DESC NULLS LAST, r.material
        LIMIT ${limitPh} OFFSET ${offsetPh}
        `,
        pageValues
      );

      const plantLabels = await spareStockPlantLabels(rows.map((r) => r.plant));

      return {
        rows: rows.map(
          (r): SpareStockMovementRow => ({
            plant: r.plant,
            plantLabel: plantLabels.get(r.plant) ?? r.plant,
            postingDate:
              r.posting_date instanceof Date
                ? r.posting_date.toISOString().slice(0, 10)
                : String(r.posting_date).slice(0, 10),
            matDoc: r.mat_doc ?? '',
            material: r.material ?? '',
            materialDescription: r.material_description ?? '',
            uom: r.uom ?? '',
            qty: num(r.qty),
            mvt: r.mvt,
            txnType: r.txn_type as SpareStockTxnType,
            supplier: r.supplier ?? '',
            callNo: r.call_no ?? '',
          })
        ),
        total,
        page: filters.page,
        pageSize: filters.pageSize,
      };
    },
    { statementTimeoutMs: appDatabaseBulkStatementTimeoutMs() }
  );
}

const CALL_KEY = `COALESCE(NULLIF(TRIM(call_no), ''), '(no call)')`;
const SUPPLIER_KEY = `COALESCE(NULLIF(supplier, ''), '(blank)')`;

/** Compressor consumption vs 2303393 defective receipts, matched on call number. */
export async function fetchDefectiveCompressorReport(
  filters: SpareStockDashFilters
): Promise<DefectiveReturnResponse> {
  const scope = buildScopeWhere({ ...filters, materials: [] }, 3);
  const values = [filters.startDate, filters.endDate, ...scope.values];

  return withAppClient(async (client) => {
    await ensureMvtMap(client);
    const { rows } = await client.query<{
      plant: string;
      call_no: string;
      supplier: string;
      material: string | null;
      material_description: string | null;
      consumed: string;
      received: string;
    }>(
      `
      WITH stock AS (
        SELECT c.*, map.kind
        FROM spare_stock_mvt_clean c
        INNER JOIN spare_stock_mvt_map map ON map.mvt = c.mvt
      ),
      cons AS (
        SELECT
          plant,
          ${CALL_KEY} AS call_no,
          ${SUPPLIER_KEY} AS supplier,
          SUM(ABS(qty)) AS consumed,
          MIN(material) AS material,
          MIN(material_description) AS material_description
        FROM stock
        WHERE ${scope.sql}
          AND kind = 'consumption'
          AND material IS DISTINCT FROM '${DEFECTIVE_COMPRESSOR_MATERIAL}'
          AND material_group ILIKE 'COMPRES%'
          AND posting_date BETWEEN $1 AND $2
        GROUP BY plant, ${CALL_KEY}, ${SUPPLIER_KEY}
      ),
      recv AS (
        SELECT
          plant,
          ${CALL_KEY} AS call_no,
          ${SUPPLIER_KEY} AS supplier,
          SUM(ABS(qty)) AS received
        FROM stock
        WHERE ${scope.sql}
          AND material = '${DEFECTIVE_COMPRESSOR_MATERIAL}'
          AND kind = 'receipt'
          AND posting_date BETWEEN $1 AND $2
        GROUP BY plant, ${CALL_KEY}, ${SUPPLIER_KEY}
      )
      SELECT
        COALESCE(c.plant, r.plant) AS plant,
        COALESCE(c.call_no, r.call_no) AS call_no,
        COALESCE(c.supplier, r.supplier) AS supplier,
        COALESCE(c.material, '') AS material,
        COALESCE(c.material_description, '') AS material_description,
        COALESCE(c.consumed, 0) AS consumed,
        COALESCE(r.received, 0) AS received
      FROM cons c
      FULL OUTER JOIN recv r
        ON c.plant = r.plant AND c.call_no = r.call_no AND c.supplier = r.supplier
      ORDER BY (COALESCE(c.consumed, 0) - COALESCE(r.received, 0)) DESC, call_no
      `,
      values
    );

    const supplierCodes = [
      ...new Set(rows.map((r) => r.supplier).filter((s) => s && s !== '(blank)')),
    ];
    const [plantLabels, supplierLabels] = await Promise.all([
      spareStockPlantLabels(rows.map((r) => r.plant)),
      spareStockSupplierLabels(supplierCodes),
    ]);

    const mapped = rows.map((r) => {
      const consumed = num(r.consumed);
      const received = num(r.received);
      return {
        plant: r.plant,
        plantLabel: plantLabels.get(r.plant) ?? r.plant,
        callNo: r.call_no,
        supplier: r.supplier,
        supplierLabel: supplierLabels.get(r.supplier) ?? r.supplier,
        material: r.material ?? '',
        materialDescription: r.material_description ?? '',
        consumed,
        received,
        outstanding: consumed - received,
      };
    });

    const kpis = mapped.reduce(
      (acc, r) => {
        acc.consumed += r.consumed;
        acc.received += r.received;
        acc.outstanding += r.outstanding;
        return acc;
      },
      { consumed: 0, received: 0, outstanding: 0 }
    );

    const byFr = new Map<
      string,
      { supplierLabel: string; consumed: number; received: number; outstanding: number }
    >();
    for (const r of mapped) {
      const cur = byFr.get(r.supplier) ?? {
        supplierLabel: r.supplierLabel,
        consumed: 0,
        received: 0,
        outstanding: 0,
      };
      cur.consumed += r.consumed;
      cur.received += r.received;
      cur.outstanding += r.outstanding;
      byFr.set(r.supplier, cur);
    }

    return {
      kpis,
      rows: mapped,
      byFranchisee: [...byFr.entries()]
        .map(([supplier, v]) => ({ supplier, ...v }))
        .sort((a, b) => b.outstanding - a.outstanding),
    };
  });
}
