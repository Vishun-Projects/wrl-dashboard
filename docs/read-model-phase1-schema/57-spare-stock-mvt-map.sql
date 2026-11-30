-- Chunk 57: editable movement-type map + clean view over latest MB51 (blank SLOC).

CREATE TABLE IF NOT EXISTS spare_stock_mvt_map (
  mvt     text PRIMARY KEY,
  kind    text NOT NULL CHECK (kind IN ('opening', 'issued', 'receipt', 'consumption')),
  effect  smallint NOT NULL CHECK (effect IN (-1, 1))
);

COMMENT ON TABLE spare_stock_mvt_map IS
  'MB51 movement types → stock kind/effect. Edit rows here; report joins this map.';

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
    effect = EXCLUDED.effect;

-- Spare Stock source: latest mb51_aging import, blank Storage Location only.
-- If import_id type must change (bigint → uuid), DROP VIEW first then recreate.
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
  AND btrim(COALESCE(r.storage_location, '')) = '';
