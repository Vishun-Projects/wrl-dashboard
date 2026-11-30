'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Loader2, Package } from 'lucide-react';
import { PageShell } from '@/components/layout/PageShell';
import { AdminTable, AdminTd, AdminTh, AdminThead, AdminTr } from '@/components/admin/AdminUi';
import { FilterSelect } from '@/components/filters/FilterSelect';
import type { FilterSelectOption } from '@/components/filters/filter-select-types';
import { formatUiDate, formatUiDateTime } from '@/lib/dates/ui-date';
import { useTableSort } from '@/lib/ui/table-sort';
import { feedback } from '@/lib/ui/feedback';
import { DateRangeSelector } from '@/modules/mis/register/components/DateRangeSelector';
import { toDateString, type ReportDateRange } from '@/modules/mis';
import { readSpareStockApiJson, SPARE_STOCK_API } from '@/modules/spare-stock-analysis/upload-client';
import type {
  DefectiveReturnResponse,
  SpareStockAggStatus,
  SpareStockBreakdownRow,
  SpareStockOptionsResponse,
  SpareStockMovementRow,
  SpareStockPlantMaterialRow,
  SpareStockRowsResponse,
  SpareStockSummaryResponse,
  SpareStockUnmappedMvt,
} from '@/modules/spare-stock-analysis/types';

const API = SPARE_STOCK_API;
const SUMMARY_CACHE_PREFIX = 'spare-stock-summary:v1:';
const SUMMARY_CACHE_TTL_MS = 30 * 60 * 1000;

const ALL_TIME: ReportDateRange = {
  start: new Date(0),
  end: new Date(),
  label: 'All Time',
};

function readSummaryCache(key: string): SpareStockSummaryResponse | null {
  try {
    const raw = sessionStorage.getItem(SUMMARY_CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: number; data: SpareStockSummaryResponse };
    if (!parsed?.data?.kpis || Date.now() - parsed.at > SUMMARY_CACHE_TTL_MS) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function writeSummaryCache(key: string, data: SpareStockSummaryResponse): void {
  try {
    sessionStorage.setItem(
      SUMMARY_CACHE_PREFIX + key,
      JSON.stringify({ at: Date.now(), data })
    );
  } catch {
    /* quota / private mode */
  }
}

const TXN_LABEL: Record<string, string> = {
  opening: 'Opening',
  receipt: 'Received',
  issued: 'Issued',
  consumption: 'Consumption',
  other: 'Other',
};

function formatQty(n: number): string {
  return n.toLocaleString('en-IN', { maximumFractionDigits: 3 });
}

function pickSingle(values: string[]): string {
  if (values.length === 0) return '';
  return values[values.length - 1] ?? '';
}

function buildParams(opts: {
  startDate: string;
  endDate: string;
  plant: string;
  supplier: string;
  material: string;
  uom: string;
  page?: number;
  pageSize?: number;
  balancePage?: number;
  balancePageSize?: number;
}): URLSearchParams {
  const params = new URLSearchParams();
  params.set('startDate', opts.startDate);
  params.set('endDate', opts.endDate);
  if (opts.plant) params.set('plants', opts.plant);
  if (opts.supplier) params.set('suppliers', opts.supplier);
  if (opts.material) params.set('materials', opts.material);
  if (opts.uom) params.set('uoms', opts.uom);
  if (opts.page) params.set('page', String(opts.page));
  if (opts.pageSize) params.set('pageSize', String(opts.pageSize));
  if (opts.balancePage) params.set('balancePage', String(opts.balancePage));
  if (opts.balancePageSize) params.set('balancePageSize', String(opts.balancePageSize));
  return params;
}

export default function SpareStockAnalysisPageClient() {
  const [dateRange, setDateRange] = useState<ReportDateRange>(ALL_TIME);
  const startDate = useMemo(() => toDateString(dateRange.start), [dateRange.start]);
  const endDate = useMemo(() => toDateString(dateRange.end), [dateRange.end]);
  const [view, setView] = useState<'stock' | 'defective'>('stock');
  const [plant, setPlant] = useState('');
  const [supplier, setSupplier] = useState('');
  const [material, setMaterial] = useState('');
  const [uom, setUom] = useState('');
  const [page, setPage] = useState(1);
  const [balancePage, setBalancePage] = useState(1);
  const pageSize = 50;
  const balancePageSize = 50;

  const [options, setOptions] = useState<SpareStockOptionsResponse>({
    plants: [],
    suppliers: [],
    materials: [],
    uoms: [],
  });
  const [summary, setSummary] = useState<SpareStockSummaryResponse | null>(null);
  const [rowsData, setRowsData] = useState<SpareStockRowsResponse | null>(null);
  const [unmapped, setUnmapped] = useState<SpareStockUnmappedMvt[]>([]);
  const [defective, setDefective] = useState<DefectiveReturnResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadStartedAt, setLoadStartedAt] = useState(() => Date.now());
  const [elapsedSec, setElapsedSec] = useState(0);
  const [aggStatus, setAggStatus] = useState<SpareStockAggStatus | null>(null);
  const [fromCache, setFromCache] = useState(false);

  const plantOpts = useMemo<FilterSelectOption[]>(() => options.plants, [options.plants]);
  const supplierOpts = useMemo<FilterSelectOption[]>(
    () => options.suppliers.map((s) => ({ value: s.value, label: s.label })),
    [options.suppliers]
  );
  const materialOpts = useMemo<FilterSelectOption[]>(
    () => options.materials.map((m) => ({ value: m.value, label: m.label })),
    [options.materials]
  );
  const uomOpts = useMemo<FilterSelectOption[]>(
    () => options.uoms.map((u) => ({ value: u, label: u })),
    [options.uoms]
  );

  const resetPage = useCallback(() => {
    setPage(1);
    setBalancePage(1);
  }, []);

  const refreshOptions = useCallback(async () => {
    try {
      const res = await fetch(`${API}?mode=options`, { credentials: 'include' });
      const data = await readSpareStockApiJson(res);
      if (!res.ok) throw new Error(String(data.error || 'Failed to load filters'));
      setOptions(data as unknown as SpareStockOptionsResponse);
    } catch {
      /* options are best-effort */
    }
  }, []);

  const load = useCallback(async () => {
    const base = { startDate, endDate, plant, supplier, material, uom };
    if (view === 'defective') {
      setLoading(true);
      setFromCache(false);
      try {
        const res = await fetch(`${API}?mode=defective&${buildParams(base).toString()}`, {
          credentials: 'include',
        });
        const json = await readSpareStockApiJson(res);
        if (!res.ok) throw new Error(String(json.error || 'Failed to load defective returns'));
        setDefective(json as unknown as DefectiveReturnResponse);
      } catch (err) {
        feedback.actionFailed(err instanceof Error ? err.message : 'Failed to load spare stock');
      } finally {
        setLoading(false);
      }
      return;
    }

    const cacheKey = buildParams({
      ...base,
      balancePage,
      balancePageSize,
    }).toString();
    const cached = readSummaryCache(cacheKey);
    if (cached) {
      setSummary(cached);
      setRowsData(null);
      setLoading(false);
      setFromCache(true);
    } else {
      setLoading(true);
      setFromCache(false);
      setLoadStartedAt(Date.now());
      setElapsedSec(0);
      setAggStatus(null);
    }

    try {
      // Summary alone — never parallel with unmapped/options (those steal pool + scan 2M rows).
      const summaryRes = await fetch(`${API}?mode=summary&${cacheKey}`, {
        credentials: 'include',
      });
      const summaryJson = await readSpareStockApiJson(summaryRes);
      if (!summaryRes.ok) throw new Error(String(summaryJson.error || 'Failed to load summary'));
      const data = summaryJson as unknown as SpareStockSummaryResponse;
      setSummary(data);
      setRowsData(null);
      writeSummaryCache(cacheKey, data);
      setFromCache(false);
      setLoading(false);

      // After KPIs: filters + unmapped (never compete with summary for the pool).
      void refreshOptions();
      void (async () => {
        try {
          const unmappedRes = await fetch(`${API}?mode=unmapped`, { credentials: 'include' });
          const unmappedJson = await readSpareStockApiJson(unmappedRes);
          if (!unmappedRes.ok) return;
          const list = (unmappedJson as { unmapped?: SpareStockUnmappedMvt[] }).unmapped;
          setUnmapped(Array.isArray(list) ? list : []);
        } catch {
          setUnmapped([]);
        }
      })();
    } catch (err) {
      if (!cached) {
        feedback.actionFailed(err instanceof Error ? err.message : 'Failed to load spare stock');
      }
      setLoading(false);
    }
  }, [startDate, endDate, plant, supplier, material, uom, view, balancePage, refreshOptions]);

  const loadMovements = useCallback(async () => {
    const base = { startDate, endDate, plant, supplier, material, uom };
    try {
      const res = await fetch(
        `${API}?mode=rows&${buildParams({ ...base, page, pageSize }).toString()}`,
        { credentials: 'include' }
      );
      const json = await readSpareStockApiJson(res);
      if (!res.ok) throw new Error(String(json.error || 'Failed to load movements'));
      setRowsData(json as unknown as SpareStockRowsResponse);
    } catch (err) {
      feedback.actionFailed(err instanceof Error ? err.message : 'Failed to load movements');
    }
  }, [startDate, endDate, plant, supplier, material, uom, page]);

  useEffect(() => {
    void load();
  }, [load]);

  // Honest wait clock while a cold summary is in flight.
  useEffect(() => {
    if (!loading || view === 'defective') return;
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - loadStartedAt) / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, [loading, view, loadStartedAt]);

  // Poll rebuild progress only while building (not every 500ms for the whole summary).
  useEffect(() => {
    if (!loading || view === 'defective') return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(`${API}?mode=agg-status`);
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as SpareStockAggStatus;
        if (!cancelled) setAggStatus(data);
      } catch {
        /* ignore */
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [loading, view]);

  const kpis = summary?.kpis;
  const last = summary?.lastImport;
  const rows = rowsData?.rows ?? [];
  const total = rowsData?.total ?? summary?.mappedMovementCount ?? 0;
  const totalPages = Math.max(1, Math.ceil((rowsData?.total ?? total) / pageSize));

  const kpiCards = [
    { label: 'Opening', value: kpis?.opening ?? 0 },
    { label: 'Issued', value: kpis?.issued ?? 0 },
    { label: 'Receipt', value: kpis?.received ?? 0 },
    { label: 'Consumption', value: kpis?.consumption ?? 0 },
    { label: 'Closing', value: kpis?.closing ?? 0 },
  ];

  return (
    <PageShell
      title="Spare Stock Analysis"
      subtitle={
        last
          ? `From MB51 Movements (blank Storage Location) · ${last.fileName} · ${last.inserted.toLocaleString()} rows · ${formatUiDateTime(last.importedAt)}`
          : 'Uses latest MB51 Movements import — blank Storage Location rows only'
      }
      icon={<Package className="h-4 w-4" />}
      actions={
        <p className="max-w-sm text-right text-[11px] leading-snug text-slate-500">
          Import via{' '}
          <a href="/report/mb51-table" className="font-medium text-slate-700 underline-offset-2 hover:underline">
            MB51 Movements
          </a>
          . Spare Stock shows blank SLOC only.
        </p>
      }
      toolbar={
        <div className="register-filter-bar border-b border-slate-200 bg-bg-canvas px-3 py-1.5">
          <div className="report-toolbar-filters-row items-end">
            <div className="report-toolbar-filters-date shrink-0">
              <DateRangeSelector
                value={dateRange.label}
                startDate={dateRange.start}
                endDate={dateRange.end}
                includeAllTime
                onChange={(range) => {
                  resetPage();
                  setDateRange(range);
                }}
              />
            </div>
            <FilterSelect
              label="Branch"
              emptyLabel="All Branches"
              options={plantOpts}
              selected={plant ? [plant] : []}
              mode="single"
              onChange={(values) => {
                resetPage();
                setPlant(pickSingle(values));
              }}
              searchPlaceholder="Search plant or branch…"
              panelClassName="w-80"
              layout="inline"
            />
            <FilterSelect
              label="Franchisee"
              emptyLabel="All Franchisees"
              options={supplierOpts}
              selected={supplier ? [supplier] : []}
              mode="single"
              onChange={(values) => {
                resetPage();
                setSupplier(pickSingle(values));
              }}
              searchPlaceholder="Search supplier…"
              panelClassName="w-64"
              layout="inline"
            />
            {view === 'stock' ? (
              <>
                <FilterSelect
                  label="Part"
                  emptyLabel="All Parts"
                  options={materialOpts}
                  selected={material ? [material] : []}
                  mode="single"
                  onChange={(values) => {
                    resetPage();
                    setMaterial(pickSingle(values));
                  }}
                  searchPlaceholder="Search material…"
                  panelClassName="w-80"
                  layout="inline"
                />
                <FilterSelect
                  label="UOM"
                  emptyLabel="All UOM"
                  options={uomOpts}
                  selected={uom ? [uom] : []}
                  mode="single"
                  onChange={(values) => {
                    resetPage();
                    setUom(pickSingle(values));
                  }}
                  searchPlaceholder="Search UOM…"
                  panelClassName="w-40"
                  layout="inline"
                />
              </>
            ) : null}
            <div className="flex items-center gap-1 self-end pb-0.5">
              <button
                type="button"
                className={`rounded-md px-2 py-1 text-[11px] font-semibold ${
                  view === 'stock'
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-white text-slate-600'
                }`}
                onClick={() => setView('stock')}
              >
                Stock
              </button>
              <button
                type="button"
                className={`rounded-md px-2 py-1 text-[11px] font-semibold ${
                  view === 'defective'
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-white text-slate-600'
                }`}
                onClick={() => setView('defective')}
              >
                Defective returns
              </button>
            </div>
            <span className="ml-auto shrink-0 self-end pb-1 text-[12px] text-slate-500">
              {loading
                ? `Loading… ${elapsedSec}s`
                : view === 'defective'
                  ? `${(defective?.rows.length ?? 0).toLocaleString()} call(s)`
                  : `${total.toLocaleString()} movements in range${fromCache ? ' · cached' : ''}`}
            </span>
          </div>
        </div>
      }
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden p-2">
          {loading && view !== 'defective' ? (
            <div className="shrink-0 rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="flex items-center justify-between gap-2 text-[12px] text-slate-700">
                <span className="font-medium">
                  {aggStatus?.status === 'running' && /plant/i.test(aggStatus.label)
                    ? aggStatus.label
                    : aggStatus?.label || 'Computing stock totals…'}
                </span>
                <span className="tabular-nums text-slate-500">{elapsedSec}s elapsed</span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-200">
                <div
                  className="h-full rounded-full bg-slate-800 transition-[width] duration-300"
                  style={{
                    width: `${
                      aggStatus?.status === 'running' && aggStatus.total > 1
                        ? Math.max(aggStatus.percent, 4)
                        : Math.min(95, 8 + elapsedSec * 2)
                    }%`,
                  }}
                />
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                {aggStatus?.status === 'running' && /plant/i.test(aggStatus.label || '')
                  ? `${aggStatus.done.toLocaleString()} / ${aggStatus.total.toLocaleString()} plants — stay on this page`
                  : elapsedSec < 15
                    ? 'Usually under 15s when the daily aggregate is already built.'
                    : `Still working (${elapsedSec}s). All Time scans every plant×part — leave this tab open.`}
              </p>
            </div>
          ) : null}
          {view === 'defective' ? (
            <DefectiveReturnsView loading={loading} data={defective} />
          ) : (
            <StockView
              loading={loading}
              kpiCards={kpiCards}
              summary={summary}
              unmapped={unmapped}
              rows={rows}
              rowsLoading={rowsData == null}
              page={page}
              totalPages={totalPages}
              total={total}
              onPage={setPage}
              balancePage={balancePage}
              onBalancePage={setBalancePage}
              onNeedMovements={() => {
                void loadMovements();
              }}
            />
          )}
      </div>
    </PageShell>
  );
}

function ScrollTableCard({
  title,
  extra,
  children,
  className = '',
}: {
  title: string;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm ${className}`}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-3 py-1.5">
        <div className="truncate text-[12px] font-semibold text-slate-700">{title}</div>
        {extra}
      </div>
      <div className="min-h-0 flex-1 overflow-auto custom-scrollbar">{children}</div>
    </div>
  );
}

function KpiRow({ cards }: { cards: Array<{ label: string; value: number }> }) {
  return (
    <div className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {cards.map((card) => (
        <div key={card.label} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 shadow-2xs">
          <div className="truncate text-[11px] font-medium text-slate-500">{card.label}</div>
          <div className="text-lg font-bold tracking-tight text-slate-900">{formatQty(card.value)}</div>
        </div>
      ))}
    </div>
  );
}

function DefectiveReturnsView({
  loading,
  data,
}: {
  loading: boolean;
  data: DefectiveReturnResponse | null;
}) {
  const [panel, setPanel] = useState<'calls' | 'franchisee'>('calls');
  const [search, setSearch] = useState('');
  const frSort = useTableSort<'supplierLabel' | 'consumed' | 'received' | 'outstanding'>({
    key: 'outstanding',
    dir: 'desc',
  });
  const callSort = useTableSort<
    | 'callNo'
    | 'plantLabel'
    | 'supplierLabel'
    | 'material'
    | 'consumed'
    | 'received'
    | 'outstanding'
  >({ key: 'outstanding', dir: 'desc' });

  const q = search.trim().toLowerCase();
  const callRows = useMemo(() => {
    const rows = data?.rows ?? [];
    const filtered = q
      ? rows.filter(
          (r) =>
            r.callNo.toLowerCase().includes(q) ||
            r.supplier.toLowerCase().includes(q) ||
            r.supplierLabel.toLowerCase().includes(q) ||
            r.plant.toLowerCase().includes(q) ||
            r.plantLabel.toLowerCase().includes(q) ||
            r.material.toLowerCase().includes(q) ||
            r.materialDescription.toLowerCase().includes(q)
        )
      : rows;
    return callSort.sorted(filtered, (row, key) =>
      key === 'material' ? `${row.material} ${row.materialDescription}` : row[key]
    );
  }, [data?.rows, q, callSort]);

  const frRows = useMemo(
    () => frSort.sorted(data?.byFranchisee ?? [], (row, key) => row[key]),
    [data?.byFranchisee, frSort]
  );

  const empty = !loading && (data?.rows.length ?? 0) === 0;
  const callCount = data?.rows.length ?? 0;
  const frCount = data?.byFranchisee.length ?? 0;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <KpiRow
        cards={[
          { label: 'Compressors consumed', value: data?.kpis.consumed ?? 0 },
          { label: 'Defective received (2303393)', value: data?.kpis.received ?? 0 },
          { label: 'Outstanding (not returned)', value: data?.kpis.outstanding ?? 0 },
        ]}
      />
      {empty ? (
        <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-6 text-[13px] leading-relaxed text-slate-700">
          <p className="font-semibold text-slate-900">Nothing to match yet</p>
          <p className="mt-1.5 max-w-2xl">
            This tab compares <span className="font-medium">compressor consumption</span> (material
            group COMPRES…) against <span className="font-medium">defective receipts of part
            2303393</span>, matched by call number. An opening-stock file (MvT 561 only) will not
            appear here — import the MB51 that includes consumption and 2303393 receipts.
          </p>
        </div>
      ) : (
        <>
          <div className="flex shrink-0 items-center gap-1">
            {(
              [
                { id: 'calls' as const, label: `By call (${callCount.toLocaleString()})` },
                { id: 'franchisee' as const, label: `By franchisee (${frCount.toLocaleString()})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                  panel === t.id
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
                onClick={() => setPanel(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {panel === 'franchisee' ? (
            <ScrollTableCard className="min-h-0 flex-1" title="By franchisee">
              <AdminTable className="w-full border-collapse text-left">
                <AdminThead>
                  <tr>
                    <AdminTh
                      sortable
                      sortKey="supplierLabel"
                      sort={frSort.sort}
                      onSort={frSort.onSort}
                    >
                      Franchisee
                    </AdminTh>
                    <AdminTh
                      align="right"
                      sortable
                      sortKey="consumed"
                      sort={frSort.sort}
                      onSort={frSort.onSort}
                    >
                      Consumed
                    </AdminTh>
                    <AdminTh
                      align="right"
                      sortable
                      sortKey="received"
                      sort={frSort.sort}
                      onSort={frSort.onSort}
                    >
                      Defective in
                    </AdminTh>
                    <AdminTh
                      align="right"
                      sortable
                      sortKey="outstanding"
                      sort={frSort.sort}
                      onSort={frSort.onSort}
                    >
                      Outstanding
                    </AdminTh>
                  </tr>
                </AdminThead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td className="px-3 py-6 text-center text-[12px] text-slate-500" colSpan={4}>
                        Loading…
                      </td>
                    </tr>
                  ) : (
                    frRows.map((r) => (
                      <AdminTr key={r.supplier}>
                        <AdminTd title={r.supplierLabel}>{r.supplierLabel}</AdminTd>
                        <AdminTd align="right">{formatQty(r.consumed)}</AdminTd>
                        <AdminTd align="right">{formatQty(r.received)}</AdminTd>
                        <AdminTd align="right">{formatQty(r.outstanding)}</AdminTd>
                      </AdminTr>
                    ))
                  )}
                </tbody>
              </AdminTable>
            </ScrollTableCard>
          ) : (
            <ScrollTableCard
              className="min-h-0 flex-1"
              title="By call (vs 2303393)"
              extra={
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search call, franchisee, part…"
                  className="h-6 w-52 rounded border border-slate-200 px-2 text-[11px] text-slate-700"
                />
              }
            >
              <AdminTable className="w-full border-collapse text-left">
                <AdminThead>
                  <tr>
                    <AdminTh sortable sortKey="callNo" sort={callSort.sort} onSort={callSort.onSort}>
                      Call
                    </AdminTh>
                    <AdminTh
                      sortable
                      sortKey="plantLabel"
                      sort={callSort.sort}
                      onSort={callSort.onSort}
                    >
                      Branch
                    </AdminTh>
                    <AdminTh
                      sortable
                      sortKey="supplierLabel"
                      sort={callSort.sort}
                      onSort={callSort.onSort}
                    >
                      Franchisee
                    </AdminTh>
                    <AdminTh sortable sortKey="material" sort={callSort.sort} onSort={callSort.onSort}>
                      Consumed part
                    </AdminTh>
                    <AdminTh
                      align="right"
                      sortable
                      sortKey="consumed"
                      sort={callSort.sort}
                      onSort={callSort.onSort}
                    >
                      Consumed
                    </AdminTh>
                    <AdminTh
                      align="right"
                      sortable
                      sortKey="received"
                      sort={callSort.sort}
                      onSort={callSort.onSort}
                    >
                      Defective in
                    </AdminTh>
                    <AdminTh
                      align="right"
                      sortable
                      sortKey="outstanding"
                      sort={callSort.sort}
                      onSort={callSort.onSort}
                    >
                      Outstanding
                    </AdminTh>
                  </tr>
                </AdminThead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td className="px-3 py-8 text-center text-[12px] text-slate-500" colSpan={7}>
                        Loading…
                      </td>
                    </tr>
                  ) : (
                    callRows.map((r, i) => {
                      const partLabel = r.material
                        ? r.materialDescription
                          ? `${r.material} — ${r.materialDescription}`
                          : r.material
                        : '—';
                      return (
                        <AdminTr key={`${r.plant}-${r.callNo}-${r.supplier}-${i}`}>
                          <AdminTd className="whitespace-nowrap">{r.callNo}</AdminTd>
                          <AdminTd className="whitespace-nowrap" title={r.plantLabel}>
                            {r.plantLabel}
                          </AdminTd>
                          <AdminTd title={r.supplierLabel}>{r.supplierLabel}</AdminTd>
                          <AdminTd title={partLabel}>{partLabel}</AdminTd>
                          <AdminTd align="right" className="whitespace-nowrap">
                            {formatQty(r.consumed)}
                          </AdminTd>
                          <AdminTd align="right" className="whitespace-nowrap">
                            {formatQty(r.received)}
                          </AdminTd>
                          <AdminTd align="right" className="whitespace-nowrap">
                            {formatQty(r.outstanding)}
                          </AdminTd>
                        </AdminTr>
                      );
                    })
                  )}
                </tbody>
              </AdminTable>
            </ScrollTableCard>
          )}
        </>
      )}
    </div>
  );
}

function StockPanelTabs({
  panel,
  onChange,
  balanceCount,
  movementCount,
}: {
  panel: 'balance' | 'movements' | 'branch';
  onChange: (p: 'balance' | 'movements' | 'branch') => void;
  balanceCount: number;
  movementCount: number;
}) {
  const tabs: Array<{ id: 'balance' | 'movements' | 'branch'; label: string }> = [
    { id: 'balance', label: `Balance (${balanceCount.toLocaleString()})` },
    { id: 'movements', label: `Movements (${movementCount.toLocaleString()})` },
    { id: 'branch', label: 'By branch' },
  ];
  return (
    <div className="flex shrink-0 items-center gap-1">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${
            panel === t.id
              ? 'bg-slate-900 text-white'
              : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
          }`}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

function StockView({
  loading,
  kpiCards,
  summary,
  unmapped,
  rows,
  rowsLoading,
  page,
  totalPages,
  total,
  onPage,
  balancePage,
  onBalancePage,
  onNeedMovements,
}: {
  loading: boolean;
  kpiCards: Array<{ label: string; value: number }>;
  summary: SpareStockSummaryResponse | null;
  unmapped: SpareStockUnmappedMvt[];
  rows: SpareStockMovementRow[];
  rowsLoading: boolean;
  page: number;
  totalPages: number;
  total: number;
  onPage: (n: number | ((p: number) => number)) => void;
  balancePage: number;
  onBalancePage: (n: number | ((p: number) => number)) => void;
  onNeedMovements: () => void;
}) {
  const [panel, setPanel] = useState<'balance' | 'movements' | 'branch'>('balance');
  useEffect(() => {
    if (panel === 'movements') onNeedMovements();
  }, [panel, page, onNeedMovements]);
  const moveSort = useTableSort<
    | 'postingDate'
    | 'plant'
    | 'matDoc'
    | 'material'
    | 'materialDescription'
    | 'uom'
    | 'qty'
    | 'mvt'
    | 'txnType'
    | 'supplier'
    | 'callNo'
  >({ key: 'postingDate', dir: 'desc' });
  const sortedRows = useMemo(
    () => moveSort.sorted(rows, (row, key) => row[key]),
    [rows, moveSort]
  );

  const kpis = summary?.kpis;
  const onlyOpening =
    !!kpis &&
    kpis.opening !== 0 &&
    kpis.issued === 0 &&
    kpis.received === 0 &&
    kpis.consumption === 0;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <KpiRow cards={kpiCards} />
      <p className="shrink-0 px-0.5 text-[11px] text-slate-500">
        Closing = Opening + Issued + Receipt + Consumption (Receipt and Consumption are negative).
      </p>
      {onlyOpening ? (
        <div className="shrink-0 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[12px] text-slate-700">
          Only opening (MvT 561) is in range — Issued / Receipt / Consumption stay 0 until those
          movements are imported.
        </div>
      ) : null}
      {unmapped.length > 0 ? (
        <div className="shrink-0 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-950">
          <span className="font-semibold">Unmapped movement types</span>
          {' — '}
          excluded from stock totals:{' '}
          {unmapped
            .map((u) => `${u.mvt}${u.mvtText ? ` (${u.mvtText})` : ''} × ${u.count.toLocaleString()}`)
            .join(' · ')}
        </div>
      ) : null}
      <StockPanelTabs
        panel={panel}
        onChange={setPanel}
        balanceCount={summary?.byPlantMaterialTotal ?? summary?.byPlantMaterial.length ?? 0}
        movementCount={summary?.mappedMovementCount ?? total}
      />
      {panel === 'balance' ? (
        <PlantMaterialTable
          className="min-h-0 flex-1"
          loading={loading}
          rows={summary?.byPlantMaterial ?? []}
          total={summary?.byPlantMaterialTotal ?? summary?.byPlantMaterial.length ?? 0}
          page={summary?.balancePage ?? balancePage}
          pageSize={summary?.balancePageSize ?? 50}
          onPage={onBalancePage}
        />
      ) : null}
      {panel === 'branch' ? (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 md:grid-cols-2">
          <BreakdownTable
            title="By branch"
            empty="No branch rows."
            loading={loading}
            rows={summary?.byBranch ?? []}
          />
          <BreakdownTable
            title="By franchisee"
            empty="No franchisee rows."
            loading={loading}
            rows={summary?.byFranchisee ?? []}
          />
        </div>
      ) : null}
      {panel === 'movements' ? (
        <ScrollTableCard
          className="min-h-0 flex-1"
          title={`Movement lines`}
          extra={
            totalPages > 1 ? (
              <div className="flex items-center gap-1 text-[11px] text-slate-600">
                <button
                  type="button"
                  className="rounded border border-slate-200 bg-white px-1.5 py-0.5 disabled:opacity-40"
                  disabled={page <= 1}
                  onClick={() => onPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span>
                  {page} / {totalPages}
                </span>
                <button
                  type="button"
                  className="rounded border border-slate-200 bg-white px-1.5 py-0.5 disabled:opacity-40"
                  disabled={page >= totalPages}
                  onClick={() => onPage((p) => p + 1)}
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : null
          }
        >
          <AdminTable className="w-full min-w-[880px] border-collapse text-left">
            <AdminThead>
              <tr>
                <AdminTh sortable sortKey="postingDate" sort={moveSort.sort} onSort={moveSort.onSort}>
                  Posting Date
                </AdminTh>
                <AdminTh sortable sortKey="plant" sort={moveSort.sort} onSort={moveSort.onSort}>
                  Branch
                </AdminTh>
                <AdminTh sortable sortKey="matDoc" sort={moveSort.sort} onSort={moveSort.onSort}>
                  Mat. Doc.
                </AdminTh>
                <AdminTh sortable sortKey="material" sort={moveSort.sort} onSort={moveSort.onSort}>
                  Part
                </AdminTh>
                <AdminTh
                  sortable
                  sortKey="materialDescription"
                  sort={moveSort.sort}
                  onSort={moveSort.onSort}
                >
                  Description
                </AdminTh>
                <AdminTh
                  align="right"
                  sortable
                  sortKey="qty"
                  sort={moveSort.sort}
                  onSort={moveSort.onSort}
                >
                  Qty
                </AdminTh>
                <AdminTh sortable sortKey="uom" sort={moveSort.sort} onSort={moveSort.onSort}>
                  UOM
                </AdminTh>
                <AdminTh sortable sortKey="mvt" sort={moveSort.sort} onSort={moveSort.onSort}>
                  MvT
                </AdminTh>
                <AdminTh sortable sortKey="txnType" sort={moveSort.sort} onSort={moveSort.onSort}>
                  Type
                </AdminTh>
                <AdminTh sortable sortKey="supplier" sort={moveSort.sort} onSort={moveSort.onSort}>
                  Franchisee
                </AdminTh>
                <AdminTh sortable sortKey="callNo" sort={moveSort.sort} onSort={moveSort.onSort}>
                  Call
                </AdminTh>
              </tr>
            </AdminThead>
            <tbody>
              {loading || rowsLoading ? (
                <tr>
                  <td className="px-3 py-8 text-center text-[12px] text-slate-500" colSpan={11}>
                    Loading…
                  </td>
                </tr>
              ) : sortedRows.length === 0 ? (
                <tr>
                  <td className="px-3 py-8 text-center text-[12px] text-slate-500" colSpan={11}>
                    No movements in this date range.
                  </td>
                </tr>
              ) : (
                sortedRows.map((r, i) => (
                  <AdminTr key={`${r.matDoc}-${r.material}-${r.mvt}-${i}`}>
                    <AdminTd className="whitespace-nowrap">{formatUiDate(r.postingDate)}</AdminTd>
                    <AdminTd className="whitespace-nowrap" title={r.plantLabel}>
                      {r.plantLabel}
                    </AdminTd>
                    <AdminTd>{r.matDoc}</AdminTd>
                    <AdminTd>{r.material}</AdminTd>
                    <AdminTd className="max-w-[16rem] truncate">{r.materialDescription}</AdminTd>
                    <AdminTd align="right">{formatQty(r.qty)}</AdminTd>
                    <AdminTd>{r.uom}</AdminTd>
                    <AdminTd>{r.mvt}</AdminTd>
                    <AdminTd>{TXN_LABEL[r.txnType] ?? r.txnType}</AdminTd>
                    <AdminTd>{r.supplier}</AdminTd>
                    <AdminTd className="whitespace-nowrap">{r.callNo}</AdminTd>
                  </AdminTr>
                ))
              )}
            </tbody>
          </AdminTable>
        </ScrollTableCard>
      ) : null}
    </div>
  );
}

function PlantMaterialTable({
  loading,
  rows,
  total,
  page,
  pageSize,
  onPage,
  className = 'h-56 shrink-0',
}: {
  loading: boolean;
  rows: SpareStockPlantMaterialRow[];
  total: number;
  page: number;
  pageSize: number;
  onPage: (n: number | ((p: number) => number)) => void;
  className?: string;
}) {
  const sort = useTableSort<
    | 'plantLabel'
    | 'material'
    | 'materialDescription'
    | 'uom'
    | 'opening'
    | 'received'
    | 'issued'
    | 'consumption'
    | 'closing'
  >({ key: 'closing', dir: 'desc' });
  const sorted = useMemo(() => sort.sorted(rows, (row, key) => row[key]), [rows, sort]);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <ScrollTableCard
      className={className}
      title={`Stock by plant + part (${total.toLocaleString()})`}
      extra={
        totalPages > 1 ? (
          <div className="flex items-center gap-1 text-[11px] text-slate-600">
            <button
              type="button"
              className="rounded border border-slate-200 bg-white px-1.5 py-0.5 disabled:opacity-40"
              disabled={page <= 1 || loading}
              onClick={() => onPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span>
              {page} / {totalPages}
            </span>
            <button
              type="button"
              className="rounded border border-slate-200 bg-white px-1.5 py-0.5 disabled:opacity-40"
              disabled={page >= totalPages || loading}
              onClick={() => onPage((p) => p + 1)}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null
      }
    >
      <AdminTable className="w-full min-w-[760px] border-collapse text-left">
        <AdminThead>
          <tr>
            <AdminTh sortable sortKey="plantLabel" sort={sort.sort} onSort={sort.onSort}>
              Branch
            </AdminTh>
            <AdminTh sortable sortKey="material" sort={sort.sort} onSort={sort.onSort}>
              Part
            </AdminTh>
            <AdminTh
              sortable
              sortKey="materialDescription"
              sort={sort.sort}
              onSort={sort.onSort}
            >
              Description
            </AdminTh>
            <AdminTh sortable sortKey="uom" sort={sort.sort} onSort={sort.onSort}>
              UOM
            </AdminTh>
            <AdminTh align="right" sortable sortKey="opening" sort={sort.sort} onSort={sort.onSort}>
              Opening
            </AdminTh>
            <AdminTh align="right" sortable sortKey="issued" sort={sort.sort} onSort={sort.onSort}>
              Issued
            </AdminTh>
            <AdminTh align="right" sortable sortKey="received" sort={sort.sort} onSort={sort.onSort}>
              Receipt
            </AdminTh>
            <AdminTh
              align="right"
              sortable
              sortKey="consumption"
              sort={sort.sort}
              onSort={sort.onSort}
            >
              Cons
            </AdminTh>
            <AdminTh align="right" sortable sortKey="closing" sort={sort.sort} onSort={sort.onSort}>
              Closing
            </AdminTh>
          </tr>
        </AdminThead>
        <tbody>
          {loading ? (
            <tr>
              <td className="px-3 py-4 text-center text-[12px] text-slate-500" colSpan={9}>
                Loading…
              </td>
            </tr>
          ) : sorted.length === 0 ? (
            <tr>
              <td className="px-3 py-4 text-center text-[12px] text-slate-500" colSpan={9}>
                No stock rows for this range.
              </td>
            </tr>
          ) : (
            sorted.map((r) => (
              <AdminTr key={r.key}>
                <AdminTd className="max-w-[12rem] truncate" title={r.plantLabel}>
                  {r.plantLabel}
                </AdminTd>
                <AdminTd>{r.material}</AdminTd>
                <AdminTd className="max-w-[16rem] truncate" title={r.materialDescription}>
                  {r.materialDescription}
                </AdminTd>
                <AdminTd>{r.uom}</AdminTd>
                <AdminTd align="right">{formatQty(r.opening)}</AdminTd>
                <AdminTd align="right">{formatQty(r.issued)}</AdminTd>
                <AdminTd align="right">{formatQty(r.received)}</AdminTd>
                <AdminTd align="right">{formatQty(r.consumption)}</AdminTd>
                <AdminTd align="right">{formatQty(r.closing)}</AdminTd>
              </AdminTr>
            ))
          )}
        </tbody>
      </AdminTable>
    </ScrollTableCard>
  );
}

function BreakdownTable({
  title,
  empty,
  loading,
  rows,
  qtyOnly = false,
}: {
  title: string;
  empty: string;
  loading: boolean;
  rows: SpareStockBreakdownRow[];
  qtyOnly?: boolean;
}) {
  const sort = useTableSort<
    'label' | 'opening' | 'received' | 'issued' | 'consumption' | 'closing'
  >({
    key: qtyOnly ? 'consumption' : 'closing',
    dir: 'desc',
  });
  const sorted = useMemo(() => sort.sorted(rows, (row, key) => row[key]), [rows, sort]);

  return (
    <ScrollTableCard title={title}>
      <AdminTable className="w-full border-collapse text-left">
        <AdminThead>
          <tr>
            <AdminTh sortable sortKey="label" sort={sort.sort} onSort={sort.onSort}>
              {qtyOnly ? 'Part' : 'Name'}
            </AdminTh>
            {qtyOnly ? (
              <AdminTh
                align="right"
                sortable
                sortKey="consumption"
                sort={sort.sort}
                onSort={sort.onSort}
              >
                Qty
              </AdminTh>
            ) : (
              <>
                <AdminTh align="right" sortable sortKey="opening" sort={sort.sort} onSort={sort.onSort}>
                  Opening
                </AdminTh>
                <AdminTh align="right" sortable sortKey="issued" sort={sort.sort} onSort={sort.onSort}>
                  Issued
                </AdminTh>
                <AdminTh align="right" sortable sortKey="received" sort={sort.sort} onSort={sort.onSort}>
                  Receipt
                </AdminTh>
                <AdminTh
                  align="right"
                  sortable
                  sortKey="consumption"
                  sort={sort.sort}
                  onSort={sort.onSort}
                >
                  Cons
                </AdminTh>
                <AdminTh align="right" sortable sortKey="closing" sort={sort.sort} onSort={sort.onSort}>
                  Closing
                </AdminTh>
              </>
            )}
          </tr>
        </AdminThead>
        <tbody>
          {loading ? (
            <tr>
              <td className="px-3 py-4 text-center text-[12px] text-slate-500" colSpan={qtyOnly ? 2 : 6}>
                Loading…
              </td>
            </tr>
          ) : sorted.length === 0 ? (
            <tr>
              <td className="px-3 py-4 text-center text-[12px] text-slate-500" colSpan={qtyOnly ? 2 : 6}>
                {empty}
              </td>
            </tr>
          ) : (
            sorted.map((r) => (
              <AdminTr key={r.key}>
                <AdminTd className="max-w-[18rem] truncate" title={r.label}>
                  {r.label}
                </AdminTd>
                {qtyOnly ? (
                  <AdminTd align="right">{formatQty(r.consumption)}</AdminTd>
                ) : (
                  <>
                    <AdminTd align="right">{formatQty(r.opening)}</AdminTd>
                    <AdminTd align="right">{formatQty(r.issued)}</AdminTd>
                    <AdminTd align="right">{formatQty(r.received)}</AdminTd>
                    <AdminTd align="right">{formatQty(r.consumption)}</AdminTd>
                    <AdminTd align="right">{formatQty(r.closing)}</AdminTd>
                  </>
                )}
              </AdminTr>
            ))
          )}
        </tbody>
      </AdminTable>
    </ScrollTableCard>
  );
}
