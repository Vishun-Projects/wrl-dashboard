-- Chunk 72: Drop redundant indexes on mis_client_import_rows to speed bulk inserts.
-- UNIQUE (batch_id, call_key) already covers batch_id lookups.
-- idx_mis_client_rows_source_call_batch already covers (source_id, call_key).

DROP INDEX IF EXISTS idx_mis_client_rows_batch;
DROP INDEX IF EXISTS idx_mis_client_rows_source_call;
