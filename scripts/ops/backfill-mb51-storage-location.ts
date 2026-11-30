#!/usr/bin/env npx tsx
/**
 * Backfill mb51_aging_rows.storage_location from local MB51 xlsx files
 * without re-importing rows. Match on doc/plant/material/mvt/date/qty/vendor/uom/text;
 * latest posting date wins when the same key appears in multiple files.
 *
 *   npx tsx scripts/ops/backfill-mb51-storage-location.ts [files...]
 */
import fs from 'node:fs';
import path from 'node:path';
import '@/lib/read-model/bootstrap-env';
import { closePool, withClient } from '@/lib/read-model/db';
import { mb51MovementDedupeKey } from '@/modules/mb51-aging/dedupe';
import { parseMb51Upload } from '@/modules/mb51-aging/parse-xlsx-zip';
import type { Mb51AgingMovement } from '@/modules/mb51-aging/types';

const DEFAULT_FILES = [
  'Mb51_01.xlsx',
  'MB51_02.xlsx',
  'MB51_03.xlsx',
  'MB51_04_30092026.xlsx',
  'MB51_Coimbatore.XLSX',
  'MB51_Combined_Part1.xlsx',
  'MB51_Combined_Part2.xlsx',
  'MB51_Oct26_1.xlsx',
  'MB51_oct26.xlsx',
];

type SlocHit = {
  sl: string;
  d: number;
  file: string;
  dc: string;
  mv: string;
  m: string;
  mt: string;
  q: number;
  v: string;
  u: string;
  tx: string;
};

function prefer(a: SlocHit, b: SlocHit): SlocHit {
  if (b.d !== a.d) return b.d > a.d ? b : a;
  if (a.sl && !b.sl) return a;
  if (b.sl && !a.sl) return b;
  return b.file >= a.file ? b : a;
}

function toHit(r: Mb51AgingMovement, file: string): SlocHit {
  return {
    sl: (r.sl ?? '').trim(),
    d: r.d,
    file,
    dc: r.dc ?? '',
    mv: r.mv ?? '',
    m: r.m ?? '',
    mt: r.mt ?? '',
    q: Number(r.q) || 0,
    v: r.v ?? '',
    u: r.u ?? '',
    tx: r.tx ?? '',
  };
}

async function parseFile(filePath: string): Promise<Mb51AgingMovement[]> {
  const buf = fs.readFileSync(filePath);
  const parsed = await parseMb51Upload(buf, path.basename(filePath));
  console.log(
    `[parse] ${path.basename(filePath)}: ${parsed.rows.length.toLocaleString()} rows` +
      (parsed.reasons.length ? ` (${parsed.reasons.slice(0, 2).join('; ')})` : '')
  );
  return parsed.rows;
}

async function main(): Promise<void> {
  const root = process.cwd();
  const args = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const files = (args.length ? args : DEFAULT_FILES).map((f) =>
    path.isAbsolute(f) ? f : path.join(root, f)
  );

  for (const f of files) {
    if (!fs.existsSync(f)) throw new Error(`Missing file: ${f}`);
  }

  const map = new Map<string, SlocHit>();
  let parsedTotal = 0;
  let withSloc = 0;

  for (const filePath of files) {
    const base = path.basename(filePath);
    const rows = await parseFile(filePath);
    parsedTotal += rows.length;
    for (const r of rows) {
      const hit = toHit(r, base);
      if (hit.sl) withSloc++;
      const key = mb51MovementDedupeKey(r);
      const prev = map.get(key);
      map.set(key, prev ? prefer(prev, hit) : hit);
    }
  }

  const entries = [...map.values()].filter((h) => h.sl !== '');
  console.log(
    `[map] unique keys=${map.size.toLocaleString()} with_sloc=${entries.length.toLocaleString()} ` +
      `(parsed ${parsedTotal.toLocaleString()}, nonblank cells ${withSloc.toLocaleString()})`
  );

  await withClient(async (client) => {
    await client.query(`
      ALTER TABLE mb51_aging_rows
        ADD COLUMN IF NOT EXISTS storage_location text NOT NULL DEFAULT ''
    `);
    // No ON COMMIT DROP — withClient is autocommit; that would drop the table immediately.
    await client.query(`DROP TABLE IF EXISTS tmp_mb51_sloc`);
    await client.query(`
      CREATE TEMP TABLE tmp_mb51_sloc (
        material_document text NOT NULL,
        plant text NOT NULL,
        material text NOT NULL,
        movement_type text NOT NULL,
        posting_date_serial integer NOT NULL,
        qty numeric NOT NULL,
        vendor text NOT NULL,
        uom text NOT NULL,
        item_text text NOT NULL,
        storage_location text NOT NULL,
        PRIMARY KEY (
          material_document, plant, material, movement_type,
          posting_date_serial, qty, vendor, uom, item_text
        )
      )
    `);

    const CHUNK = 2_000;
    for (let i = 0; i < entries.length; i += CHUNK) {
      const chunk = entries.slice(i, i + CHUNK);
      const values: unknown[] = [];
      const ph: string[] = [];
      let p = 1;
      for (const h of chunk) {
        ph.push(
          `($${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++})`
        );
        values.push(h.dc, h.mv, h.m, h.mt, h.d, h.q, h.v, h.u, h.tx, h.sl);
      }
      await client.query(
        `INSERT INTO tmp_mb51_sloc (
           material_document, plant, material, movement_type, posting_date_serial,
           qty, vendor, uom, item_text, storage_location
         ) VALUES ${ph.join(',')}
         ON CONFLICT DO NOTHING`,
        values
      );
      if ((i / CHUNK) % 10 === 0 || i + CHUNK >= entries.length) {
        console.log(
          `[load] tmp ${Math.min(i + CHUNK, entries.length).toLocaleString()} / ${entries.length.toLocaleString()}`
        );
      }
    }

    const before = await client.query<{ n: string; blank: string }>(`
      SELECT count(*)::text AS n,
             count(*) FILTER (WHERE btrim(storage_location) = '')::text AS blank
      FROM mb51_aging_rows
    `);

    const matched = await client.query<{ n: string }>(`
      SELECT count(*)::text AS n
      FROM mb51_aging_rows r
      JOIN tmp_mb51_sloc t
        ON t.material_document = coalesce(r.material_document, '')
       AND t.plant = coalesce(r.plant, '')
       AND t.material = coalesce(r.material, '')
       AND t.movement_type = coalesce(r.movement_type, '')
       AND t.posting_date_serial = r.posting_date_serial
       AND t.qty = r.qty
       AND t.vendor = coalesce(r.vendor, '')
       AND t.uom = coalesce(r.uom, '')
       AND t.item_text = coalesce(r.item_text, '')
    `);

    const upd = await client.query(`
      UPDATE mb51_aging_rows r
      SET storage_location = t.storage_location
      FROM tmp_mb51_sloc t
      WHERE t.material_document = coalesce(r.material_document, '')
        AND t.plant = coalesce(r.plant, '')
        AND t.material = coalesce(r.material, '')
        AND t.movement_type = coalesce(r.movement_type, '')
        AND t.posting_date_serial = r.posting_date_serial
        AND t.qty = r.qty
        AND t.vendor = coalesce(r.vendor, '')
        AND t.uom = coalesce(r.uom, '')
        AND t.item_text = coalesce(r.item_text, '')
        AND r.storage_location IS DISTINCT FROM t.storage_location
    `);

    const after = await client.query<{ n: string; blank: string }>(`
      SELECT count(*)::text AS n,
             count(*) FILTER (WHERE btrim(storage_location) = '')::text AS blank
      FROM mb51_aging_rows
    `);

    console.log(
      `[db] rows=${before.rows[0]?.n} blank_before=${before.rows[0]?.blank} ` +
        `matched=${matched.rows[0]?.n} updated=${upd.rowCount ?? 0} ` +
        `blank_after=${after.rows[0]?.blank}`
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
