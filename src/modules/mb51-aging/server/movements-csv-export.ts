import { withBulkReadClient } from '@/lib/read-model/db';
import { csvDownloadHeaders, responseForCsvStream } from '@/lib/net/csv-gzip-response';
import { resolveImportOn } from '@/modules/mb51-aging/server/snapshot-read';

const BATCH = 20_000;

const CSV_HEADERS = [
  'Seq #',
  'Posting Date',
  'Plant',
  'Material Document',
  'Movement Type',
  'Movement Text',
  'Call No',
  'Storage Location',
  'Material Code',
  'Material Description',
  'Material Group',
  'Quantity',
  'UoM',
  'Vendor Code',
  'SAP Vendor Name',
] as const;

export type Mb51MovementsExportFilters = {
  importId?: string | null;
  dateFrom?: number | null;
  dateTo?: number | null;
  plants?: string[];
  vendors?: string[];
  groups?: string[];
  materials?: string[];
  movements?: string[];
  q?: string;
};

function escapeCsv(val: unknown): string {
  if (val == null) return '';
  const s = String(val);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Shared WHERE for movements list + export (params start at $1 = import_id). */
export function buildMb51MovementsWhere(
  importId: string,
  opts: Mb51MovementsExportFilters
): { where: string; params: unknown[]; next: number } {
  const clauses: string[] = ['import_id = $1'];
  const params: unknown[] = [importId];
  let p = 2;

  if (opts.dateFrom != null && Number.isFinite(opts.dateFrom)) {
    clauses.push(`posting_date_serial >= $${p++}`);
    params.push(opts.dateFrom);
  }
  if (opts.dateTo != null && Number.isFinite(opts.dateTo)) {
    clauses.push(`posting_date_serial <= $${p++}`);
    params.push(opts.dateTo);
  }
  if (opts.plants?.length) {
    clauses.push(`plant = ANY($${p++})`);
    params.push(opts.plants);
  }
  if (opts.vendors?.length) {
    clauses.push(`vendor = ANY($${p++})`);
    params.push(opts.vendors);
  }
  if (opts.groups?.length) {
    clauses.push(`material_group = ANY($${p++})`);
    params.push(opts.groups);
  }
  if (opts.materials?.length) {
    clauses.push(`material = ANY($${p++})`);
    params.push(opts.materials);
  }
  if (opts.movements?.length) {
    clauses.push(`movement_type = ANY($${p++})`);
    params.push(opts.movements);
  }
  const q = (opts.q || '').trim().toLowerCase();
  if (q) {
    clauses.push(
      `(lower(material) LIKE $${p} OR lower(material_description) LIKE $${p} OR lower(vendor) LIKE $${p} OR lower(vendor_name) LIKE $${p} OR lower(material_document) LIKE $${p} OR lower(plant) LIKE $${p} OR lower(item_text) LIKE $${p} OR lower(movement_type_text) LIKE $${p} OR lower(storage_location) LIKE $${p})`
    );
    params.push(`%${q}%`);
    p++;
  }

  return { where: clauses.join(' AND '), params, next: p };
}

export async function buildMb51MovementsCsvStream(
  opts: Mb51MovementsExportFilters
): Promise<Response> {
  const latest = await withBulkReadClient((client) => resolveImportOn(client, opts.importId));
  const filename = `MB51_Movements_${new Date().toISOString().slice(0, 10)}.csv`;
  const headers = csvDownloadHeaders({ fileName: filename, gzip: false });

  if (!latest) {
    const empty = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        controller.enqueue(enc.encode('\uFEFF'));
        controller.enqueue(enc.encode(CSV_HEADERS.map(escapeCsv).join(',') + '\r\n'));
        controller.close();
      },
    });
    return responseForCsvStream(empty, headers);
  }

  const { where, params, next } = buildMb51MovementsWhere(latest.id, opts);
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const closed = () => controller.desiredSize === null;
      const enqueue = (bytes: Uint8Array): boolean => {
        if (closed()) return false;
        try {
          controller.enqueue(bytes);
          return true;
        } catch {
          return false;
        }
      };

      try {
        if (!enqueue(encoder.encode('\uFEFF'))) return;
        if (!enqueue(encoder.encode(CSV_HEADERS.map(escapeCsv).join(',') + '\r\n'))) return;

        let afterSeq = -1;
        let rowNo = 0;
        for (;;) {
          const batch = await withBulkReadClient(async (client) => {
            await client.query(`
              ALTER TABLE mb51_aging_rows
                ADD COLUMN IF NOT EXISTS storage_location text NOT NULL DEFAULT ''
            `);
            const res = await client.query<{
              seq_order: number;
              posting_date: Date;
              plant: string;
              material_document: string;
              movement_type: string;
              movement_type_text: string;
              item_text: string;
              storage_location: string;
              material: string;
              material_description: string;
              material_group: string;
              qty: string;
              uom: string;
              vendor: string;
              vendor_name: string;
            }>(
              `
              SELECT seq_order, posting_date, plant, material_document, movement_type,
                     movement_type_text, item_text, storage_location, material,
                     material_description, material_group, qty, uom, vendor, vendor_name
              FROM mb51_aging_rows
              WHERE ${where}
                AND seq_order > $${next}
              ORDER BY seq_order ASC
              LIMIT $${next + 1}
              `,
              [...params, afterSeq, BATCH]
            );
            return res.rows;
          });

          if (!batch.length) break;

          const lines: string[] = [];
          for (const r of batch) {
            rowNo += 1;
            const d =
              r.posting_date instanceof Date
                ? [
                    String(r.posting_date.getUTCDate()).padStart(2, '0'),
                    String(r.posting_date.getUTCMonth() + 1).padStart(2, '0'),
                    String(r.posting_date.getUTCFullYear()),
                  ].join('.')
                : String(r.posting_date).slice(0, 10);
            lines.push(
              [
                rowNo,
                d,
                r.plant,
                r.material_document,
                r.movement_type,
                r.movement_type_text,
                r.item_text,
                r.storage_location,
                r.material,
                r.material_description,
                r.material_group,
                r.qty,
                r.uom,
                r.vendor,
                r.vendor_name,
              ]
                .map(escapeCsv)
                .join(',')
            );
          }
          if (!enqueue(encoder.encode(lines.join('\r\n') + '\r\n'))) return;
          afterSeq = batch[batch.length - 1].seq_order;
          if (batch.length < BATCH) break;
        }
        controller.close();
      } catch (err) {
        try {
          controller.error(err);
        } catch {
          /* already closed */
        }
      }
    },
  });

  return responseForCsvStream(stream, headers);
}
