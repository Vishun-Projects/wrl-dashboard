-- Chunk 71: MB51 Storage Location (SLOC) for Spare Stock blank-only filter.

ALTER TABLE mb51_aging_rows
  ADD COLUMN IF NOT EXISTS storage_location text NOT NULL DEFAULT '';

COMMENT ON COLUMN mb51_aging_rows.storage_location IS
  'SAP Storage Location (SLOC). Spare Stock Analysis uses blank SLOC rows only.';

CREATE INDEX IF NOT EXISTS idx_mb51_aging_rows_import_blank_sloc
  ON mb51_aging_rows (import_id)
  WHERE btrim(storage_location) = '';
