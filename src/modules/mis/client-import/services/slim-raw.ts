/**
 * Columns kept in mis_client_import_rows.raw after normalize.
 * Full source files stay on disk/blob for IMPORT_FILE_RETENTION_DAYS; raw is only
 * for report SQL (dates / customer / state) — not a second copy of the workbook.
 */
export const MIS_CLIENT_RAW_KEEP_KEYS = [
  'Call Log Date',
  'VDate',
  'State',
  'Entity Name',
  'Customer Name',
  'CustomerName',
  'Customer',
  'Town',
  'Branchname',
  // Cadbury filter audit on stored rows (optional; tiny)
  'Service_Provider',
] as const;

const KEEP = new Set<string>(MIS_CLIENT_RAW_KEEP_KEYS);

/** Drop unused Excel/CSV columns before INSERT — cuts jsonb/TOAST write cost. */
export function slimImportRaw(raw: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of KEEP) {
    const value = raw[key];
    if (value != null && value !== '') out[key] = value;
  }
  return out;
}
