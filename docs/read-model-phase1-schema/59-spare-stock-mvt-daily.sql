-- Chunk 59: daily buckets for Spare Stock All-Time KPIs (blank SLOC × mapped MvT).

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
);

ALTER TABLE spare_stock_mvt_daily
  ADD COLUMN IF NOT EXISTS line_count bigint NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_spare_stock_mvt_daily_import_date
  ON spare_stock_mvt_daily (import_id, posting_date);

CREATE TABLE IF NOT EXISTS spare_stock_agg_meta (
  import_id uuid PRIMARY KEY,
  movement_count bigint NOT NULL,
  built_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE spare_stock_mvt_daily IS
  'Pre-agg of latest MB51 blank-SLOC mapped movements. Rebuilt when import_id changes.';
