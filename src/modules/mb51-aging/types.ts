export type Mb51AgingMovement = {
  d: number;      // Excel serial posting date
  q: number;      // Quantity in unit of entry
  m: string;      // Material code
  md: string;     // Material description
  g: string;      // Material group
  u: string;      // Unit of measure
  v: string;      // Vendor / supplier code
  vn: string;     // SAP Vendor Name (from SAP Vendor Master when code matches)
  mv: string;     // Plant
  s: number;      // Sequence order
  dc?: string;    // Material document
  mt?: string;    // Movement type
  mtx?: string;   // Movement type text
  tx?: string;    // SAP Text (item text) — CRM call no when filled
  /** SAP Storage Location (SLOC). Spare Stock uses blank only. */
  sl?: string;
  /** SAP Amt.in Loc.Cur. — local-currency amount (may be negative). */
  amt?: number | null;
};

export type Mb51AgingImportMeta = {
  id: string;
  fileName: string;
  uploadedBy: string | null;
  rowCount: number;
  plantCount: number;
  materialCount: number;
  importedAt: string;
  /** True when default FIFO snapshot is ready for fast paint. */
  snapshotReady?: boolean;
  minPostingSerial?: number;
  maxPostingSerial?: number;
};

export type Mb51AgingGroupBy = 'mat' | 'vendor' | 'group' | 'vm';

export type Mb51AgingReportParams = {
  basis: number;
  from: number;
  to: number;
  groupBy: Mb51AgingGroupBy;
  plants: string[];
  vendors: string[];
  groups: string[];
  materials: string[];
  excludedMaterials: string[];
};

/** Snapshot summary — KPIs without movement layers. */
export type Mb51AgingSummary = {
  paramHash: string;
  tot: number[];
  gb: Mb51AgingGroupBy;
  basis: number;
  from: number;
  to: number;
  maxD: number;
  fullTot: number;
  used: number;
  negMat: number;
  negQty: number;
  plugged: number;
  plugQty: number;
  stockMat: number;
  rowCount: number;
  /** True DISTINCT counts for filter labels (not capped list length). */
  facetTotals?: {
    vendors: number;
    materials: number;
    groups: number;
    plants: number;
    movements: number;
  };
};

/** Thin agg row for table (no det/fg). */
export type Mb51AgingThinRow = {
  groupKey: string;
  a?: string;
  b?: string;
  c?: string;
  d?: string;
  e?: string;
  u?: string;
  bk: number[];
  total: number;
  full: number;
  n: number;
};

export type Mb51AgingApiResponse = {
  latestImport: Mb51AgingImportMeta | null;
  rows: Mb51AgingMovement[];
};

export type Mb51AgingSavePayload = {
  fileName: string;
  rows: Mb51AgingMovement[];
  replaceExisting?: boolean;
};

export type Mb51AgingBucket = {
  k: string;
  l: string;
  min: number;
  max: number;
  c: string;
};

export type Mb51AgingAggRow = {
  a?: string;  // Vendor code
  b?: string;  // Vendor name
  c?: string;  // Material group
  d?: string;  // Material code
  e?: string;  // Material description
  u?: string;  // UoM
  bk: number[];
  det: [Mb51AgingMovement, number, number][][]; // per bucket: [movement, allocatedQty, ageInDays]
  total: number; // stock as on basis (sum of aging buckets)
  full: number; // net stock of all records in file (no date limit)
  fg: [Mb51AgingMovement[], number][]; // plant+vendor+material groups contributing to full
  n: number;
  [key: string]: unknown;
};

export type Mb51AgingResult = {
  rows: Mb51AgingAggRow[];
  tot: number[];
  gb: 'mat' | 'vendor' | 'group' | 'vm';
  basis: number;
  from: number;
  to: number;
  maxD: number; // latest posting date in file
  fullTot: number; // sum of full stock for displayed groups
  used: number;
  negMat: number;
  negQty: number;
  plugged: number;
  plugQty: number;
  stockMat: number;
};
