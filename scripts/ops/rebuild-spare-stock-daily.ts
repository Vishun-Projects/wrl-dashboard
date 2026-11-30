#!/usr/bin/env npx tsx
/**
 * Create (once) + refill spare_stock_mvt_daily for the latest MB51 import.
 * Disables lock_timeout so DDL/INSERT can wait out live API queries.
 */
import '@/lib/read-model/bootstrap-env';
import { closePool, withClient } from '@/lib/read-model/db';

const DEFECTIVE = '2303393';

async function main(): Promise<void> {
  await withClient(async (client) => {
    // withClient defaults lock_timeout ~10s — that is what killed the previous run.
    await client.query(`SET lock_timeout = 0`);
    await client.query(`SET statement_timeout = 0`);
    console.log('[daily] waiting for locks if any (lock_timeout=0)…');

    await client.query(`
      CREATE TABLE IF NOT EXISTS spare_stock_mvt_map (
        mvt text PRIMARY KEY,
        kind text NOT NULL,
        effect smallint NOT NULL
      )`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS spare_stock_mvt_daily (
        import_id uuid NOT NULL,
        plant text NOT NULL,
        supplier text NOT NULL,
        material text NOT NULL,
        material_description text,
        uom text NOT NULL,
        posting_date date NOT NULL,
        kind text NOT NULL,
        effect smallint NOT NULL,
        qty numeric NOT NULL,
        line_count bigint NOT NULL DEFAULT 0,
        PRIMARY KEY (import_id, plant, supplier, material, uom, posting_date, kind)
      )`);

    const col = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'spare_stock_mvt_daily'
           AND column_name = 'line_count'
       ) AS exists`
    );
    if (!col.rows[0]?.exists) {
      console.log('[daily] adding line_count column…');
      await client.query(
        `ALTER TABLE spare_stock_mvt_daily ADD COLUMN line_count bigint NOT NULL DEFAULT 0`
      );
    }

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_spare_stock_mvt_daily_import_date
        ON spare_stock_mvt_daily (import_id, posting_date)
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS spare_stock_agg_meta (
        import_id uuid PRIMARY KEY,
        movement_count bigint NOT NULL,
        built_at timestamptz NOT NULL DEFAULT now()
      )`);

    const latest = await client.query<{ id: string }>(
      `SELECT id::text AS id FROM mb51_aging_imports ORDER BY imported_at DESC NULLS LAST LIMIT 1`
    );
    const importId = latest.rows[0]?.id;
    if (!importId) throw new Error('No mb51_aging_imports row');
    console.log(`[daily] import_id=${importId}`);

    console.log('[daily] clearing old buckets…');
    await client.query(`DELETE FROM spare_stock_mvt_daily`);
    await client.query(`DELETE FROM spare_stock_agg_meta`);

    const plants = await client.query<{ plant: string }>(
      `
      SELECT DISTINCT r.plant
      FROM mb51_aging_rows r
      INNER JOIN spare_stock_mvt_map map ON map.mvt = r.movement_type
      WHERE r.import_id = $1::uuid
        AND BTRIM(COALESCE(r.storage_location, '')) = ''
        AND r.material IS DISTINCT FROM $2
        AND r.plant IS NOT NULL AND r.plant <> ''
      ORDER BY r.plant
      `,
      [importId, DEFECTIVE]
    );
    const plantList = plants.rows.map((r) => r.plant);
    console.log(`[daily] aggregating ${plantList.length} plants…`);

    const t0 = Date.now();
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
        AND r.material IS DISTINCT FROM $3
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
        material_description = COALESCE(
          EXCLUDED.material_description,
          spare_stock_mvt_daily.material_description
        )
    `;
    for (let i = 0; i < plantList.length; i++) {
      const plant = plantList[i]!;
      await client.query(insertSql, [importId, plant, DEFECTIVE]);
      const pct = Math.round((100 * (i + 1)) / plantList.length);
      console.log(`[daily] ${i + 1}/${plantList.length} (${pct}%) ${plant}`);
    }
    const counted = await client.query<{ n: string; buckets: string }>(
      `SELECT COALESCE(SUM(line_count),0)::text AS n, COUNT(*)::text AS buckets
       FROM spare_stock_mvt_daily WHERE import_id = $1::uuid`,
      [importId]
    );
    const movementCount = Number(counted.rows[0]?.n) || 0;
    await client.query(
      `INSERT INTO spare_stock_agg_meta (import_id, movement_count) VALUES ($1::uuid, $2)
       ON CONFLICT (import_id) DO UPDATE SET
         movement_count = EXCLUDED.movement_count,
         built_at = now()`,
      [importId, movementCount]
    );
    console.log(
      `[daily] done in ${Date.now() - t0}ms · lines=${movementCount} · buckets=${counted.rows[0]?.buckets}`
    );
  });
  await closePool();
}

main().catch(async (err) => {
  console.error(err);
  try {
    await closePool();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
