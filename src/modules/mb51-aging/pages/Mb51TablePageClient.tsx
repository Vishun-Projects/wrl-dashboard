'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import Link from 'next/link';
import * as XLSX from 'xlsx';
import type { Mb51AgingImportMeta, Mb51AgingMovement } from '@/modules/mb51-aging/types';
import {
  downloadMb51MovementsCsv,
  fetchMb51Facets,
  fetchMb51Meta,
  fetchMb51MovementsPage,
} from '@/modules/mb51-aging/api-client';
import { feedback } from '@/lib/ui/feedback';
import { saveMb51AgingRows } from '@/modules/mb51-aging/save-client';
import {
  downloadMb51TemplateCsv,
  formatMb51ParseFailure,
  listLoadedSheetNames,
  parseMb51Workbook,
} from '@/modules/mb51-aging/parse-workbook';
import {
  MB51_XLSX_ZIP_FALLBACK_BYTES,
  parseMb51Upload,
  parseMb51XlsxZip,
} from '@/modules/mb51-aging/parse-xlsx-zip';

const DAY = 86400000;
const EPOCH_OFFSET = 25569;

type MovementRow = {
  d: number;
  q: number;
  m: string;
  md: string;
  g: string;
  u: string;
  v: string;
  vn: string;
  mv: string;
  s: number;
  dc: string;
  mt: string;
  mtx: string;
  tx: string;
};

type OptionItem = { id: string; text: string; lc: string };
type SheetOption = { name: string; rowCount: number };

const dateToSerial = (s: string): number | null => {
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  if (!y || !m || !d) return null;
  return Date.UTC(y, m - 1, d) / DAY + EPOCH_OFFSET;
};

const serialToISO = (n: number): string => {
  try {
    return new Date(Math.round((n - EPOCH_OFFSET) * DAY)).toISOString().slice(0, 10);
  } catch {
    return '';
  }
};

const serialToDMY = (n: number): string => {
  const iso = serialToISO(n);
  if (!iso || iso.length < 10) return '–';
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
};

const fmtQty = (v: number): string => {
  if (v === 0 || Math.abs(v) < 1e-9) return '–';
  const formatted = Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  return v < 0 ? `(${formatted})` : formatted;
};

const asString = (value: unknown): string => (value == null ? '' : String(value).trim());
const asFiniteNumber = (value: unknown, fallback = 0): number => {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
};

/**
 * API/database rows can contain optional fields. Normalize them once so that
 * the table, filtering, sorting, and Excel export only work with defined values.
 */
function normalizeMovement(value: unknown, index: number): MovementRow {
  const row = value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};

  return {
    d: asFiniteNumber(row.d),
    q: asFiniteNumber(row.q),
    m: asString(row.m),
    md: asString(row.md),
    g: asString(row.g),
    u: asString(row.u),
    v: asString(row.v),
    vn: asString(row.vn),
    mv: asString(row.mv),
    s: asFiniteNumber(row.s, index),
    dc: asString(row.dc),
    mt: asString(row.mt),
    mtx: asString(row.mtx),
    tx: asString(row.tx),
  };
}

const MB51_FILE_RE = /\.(xlsx|xlsm|xls|csv)$/i;

function pickMb51Files(list: FileList | File[] | null | undefined): File[] {
  return [...(list ?? [])].filter((f) => MB51_FILE_RE.test(f.name));
}

function MultiSelectDropdown({
  label,
  items,
  selected,
  onChange,
  totalCount,
  loadOptions,
  onDiscover,
}: {
  label: string;
  items: OptionItem[];
  selected: Set<string>;
  onChange: (selection: Set<string>) => void;
  totalCount?: number;
  loadOptions?: (q: string) => Promise<OptionItem[]>;
  onDiscover?: (item: OptionItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [remote, setRemote] = useState<OptionItem[] | null>(null);
  const [searching, setSearching] = useState(false);
  const popRef = useRef<HTMLDivElement>(null);
  const searchGen = useRef(0);
  const loadRef = useRef(loadOptions);
  loadRef.current = loadOptions;

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (popRef.current && !popRef.current.contains(event.target as Node)) setOpen(false);
    }
    if (open) document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  useEffect(() => {
    if (!loadRef.current) {
      setRemote(null);
      setSearching(false);
      return;
    }
    const q = query.trim();
    if (!q) {
      setRemote(null);
      setSearching(false);
      return;
    }
    const gen = ++searchGen.current;
    setSearching(true);
    const t = window.setTimeout(() => {
      void loadRef
        .current?.(q)
        .then((hits) => {
          if (gen !== searchGen.current) return;
          setRemote(hits);
        })
        .catch(() => {
          if (gen !== searchGen.current) return;
          setRemote([]);
        })
        .finally(() => {
          if (gen === searchGen.current) setSearching(false);
        });
    }, 280);
    return () => window.clearTimeout(t);
  }, [query]);

  const shown = useMemo(() => {
    const search = query.trim().toLowerCase();
    const dedupe = (list: OptionItem[]) => {
      const byId = new Map<string, OptionItem>();
      for (const i of list) if (!byId.has(i.id)) byId.set(i.id, i);
      return [...byId.values()];
    };
    if (remote) return dedupe(remote);
    return dedupe(search ? items.filter((item) => item.lc.includes(search)) : items);
  }, [items, query, remote]);

  const limit = 400;
  const visibleItems = shown.slice(0, limit);

  const buttonText = useMemo(() => {
    const count = selected.size;
    const allN = totalCount ?? items.length;
    if (count === 0) return `All ${label} (${allN.toLocaleString('en-IN')})`;
    if (count === 1) {
      const match =
        items.find((item) => selected.has(item.id)) ??
        remote?.find((item) => selected.has(item.id));
      return match ? match.text : '1 selected';
    }
    return `${count} selected`;
  }, [selected, label, items, totalCount, remote]);

  return (
    <div className={`ms ${open ? 'open' : ''}`} ref={popRef}>
      <div
        className="ms-btn"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setOpen((value) => !value);
          }
        }}
      >
        <span className="t">{buttonText}</span>
      </div>
      {open && (
        <div className="ms-pop">
          <div className="ms-top">
            <input
              type="text"
              placeholder="Search…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              autoFocus
            />
            <button
              type="button"
              onClick={() => {
                const next = new Set(selected);
                shown.forEach((item) => {
                  next.add(item.id);
                  onDiscover?.(item);
                });
                onChange(next);
              }}
            >
              All shown
            </button>
            <button type="button" onClick={() => onChange(new Set())}>Clear</button>
          </div>
          <div className="ms-list">
            {visibleItems.length > 0 ? (
              visibleItems.map((item) => (
                <label key={item.id} className="ms-item">
                  <input
                    type="checkbox"
                    checked={selected.has(item.id)}
                    onChange={(event) => {
                      const next = new Set(selected);
                      if (event.target.checked) {
                        next.add(item.id);
                        onDiscover?.(item);
                      } else next.delete(item.id);
                      onChange(next);
                    }}
                  />
                  <span>{item.text}</span>
                </label>
              ))
            ) : (
              <div className="empty">{searching ? 'Searching…' : 'No match'}</div>
            )}
          </div>
          <div className="ms-foot">
            {remote
              ? `${shown.length} match${shown.length === 1 ? '' : 'es'}${searching ? '…' : ''}`
              : `${shown.length} of ${(totalCount ?? items.length).toLocaleString('en-IN')} shown`}
            {shown.length > limit ? ` (first ${limit} – refine search)` : ''}
          </div>
        </div>
      )}
    </div>
  );
}

const MB51_ACTIVE_IMPORT_KEY = 'mb51.activeImportId';

function readStoredImportId(): string | null {
  try {
    return localStorage.getItem(MB51_ACTIVE_IMPORT_KEY);
  } catch {
    return null;
  }
}

function writeStoredImportId(id: string | null) {
  try {
    if (id) localStorage.setItem(MB51_ACTIVE_IMPORT_KEY, id);
    else localStorage.removeItem(MB51_ACTIVE_IMPORT_KEY);
  } catch {
    /* ignore */
  }
}

export default function Mb51TablePageClient() {
  const [rows, setRows] = useState<MovementRow[]>([]);
  const [latestImport, setLatestImport] = useState<Mb51AgingImportMeta | null>(null);
  const [imports, setImports] = useState<Mb51AgingImportMeta[]>([]);
  const [activeImportId, setActiveImportId] = useState<string | null>(null);
  /** Escape hatch only — default grows the one overall dataset / snapshot. */
  const [forceNewImport, setForceNewImport] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadMsg, setLoadMsg] = useState('Loading MB51 Movements Data from portal database…');
  const [isErrMsg, setIsErrMsg] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [wbInstance, setWbInstance] = useState<XLSX.WorkBook | null>(null);
  const [workbookFileName, setWorkbookFileName] = useState('MB51_Export.xlsx');
  const [availableSheets, setAvailableSheets] = useState<SheetOption[]>([]);
  const [selectedSheets, setSelectedSheets] = useState<Set<string>>(new Set());

  // Filters
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [minDateLimit, setMinDateLimit] = useState('');
  const [maxDateLimit, setMaxDateLimit] = useState('');
  const [selectedVendors, setSelectedVendors] = useState<Set<string>>(new Set());
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set());
  const [selectedMaterials, setSelectedMaterials] = useState<Set<string>>(new Set());
  const [selectedPlants, setSelectedPlants] = useState<Set<string>>(new Set());
  const [selectedMovements, setSelectedMovements] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState('s');
  const [sortDir, setSortDir] = useState(1);

  // Pagination
  const PAGE_SIZE = 100;
  const [page, setPage] = useState(1);
  const [pageLoading, setPageLoading] = useState(false);
  const [serverKpis, setServerKpis] = useState({
    filteredCount: 0,
    netQty: 0,
    receiptQty: 0,
    issueQty: 0,
    uniqueMaterials: 0,
    uniqueVendors: 0,
    uniquePlants: 0,
  });
  const [totalCount, setTotalCount] = useState(0);
  const [facetVendors, setFacetVendors] = useState<OptionItem[]>([]);
  const [facetGroups, setFacetGroups] = useState<OptionItem[]>([]);
  const [facetMaterials, setFacetMaterials] = useState<OptionItem[]>([]);
  const [facetPlants, setFacetPlants] = useState<OptionItem[]>([]);
  const [facetMovements, setFacetMovements] = useState<OptionItem[]>([]);
  const [facetTotals, setFacetTotals] = useState({
    vendors: 0,
    materials: 0,
    groups: 0,
    plants: 0,
    movements: 0,
  });

  const initFromRows = useCallback((sourceRows: unknown[]) => {
    const normalizedRows = sourceRows.map((row, index) => normalizeMovement(row, index));
    if (!normalizedRows.length) return;

    let min = Infinity;
    let max = -Infinity;
    for (const row of normalizedRows) {
      if (row.d < min) min = row.d;
      if (row.d > max) max = row.d;
    }

    const minISO = serialToISO(min);
    const maxISO = serialToISO(max);
    setDateFrom(minISO);
    setDateTo(maxISO);
    setMinDateLimit(minISO);
    setMaxDateLimit(maxISO);
    setRows(normalizedRows);
    setShowUpload(false);
    setPage(1);
  }, []);

  const selectImport = useCallback((id: string | null) => {
    setActiveImportId(id);
    writeStoredImportId(id);
  }, []);

  const refreshMovements = useCallback(async () => {
    const fromSerial = dateToSerial(dateFrom);
    const toSerial = dateToSerial(dateTo);
    const data = await fetchMb51MovementsPage({
      importId: activeImportId,
      offset: (page - 1) * PAGE_SIZE,
      limit: PAGE_SIZE,
      dateFrom: fromSerial,
      dateTo: toSerial,
      plants: [...selectedPlants],
      vendors: [...selectedVendors],
      groups: [...selectedGroups],
      materials: [...selectedMaterials],
      movements: [...selectedMovements],
      q: searchQuery,
    });
    setServerKpis(data.kpis);
    setTotalCount(data.totalCount);
    setRows(data.rows.map((r, idx) => normalizeMovement(r, (page - 1) * PAGE_SIZE + idx)));
  }, [
    activeImportId,
    dateFrom,
    dateTo,
    page,
    selectedPlants,
    selectedVendors,
    selectedGroups,
    selectedMaterials,
    selectedMovements,
    searchQuery,
  ]);

  useEffect(() => {
    let active = true;
    async function loadSavedData() {
      try {
        setLoading(true);
        setLoadMsg('Loading…');
        const preferred = readStoredImportId();
        const meta = await fetchMb51Meta(preferred);
        if (!active) return;
        setImports(meta.imports ?? []);
        if (!meta.latestImport) {
          setLoadMsg('No saved data found in database. Please upload your MB51 export file.');
          setShowUpload(true);
          return;
        }
        selectImport(meta.latestImport.id);
        setLatestImport(meta.latestImport);
        const mn = meta.latestImport.minPostingSerial ?? 0;
        const mx = meta.latestImport.maxPostingSerial ?? 0;
        const minISO = serialToISO(mn);
        const maxISO = serialToISO(mx);
        setDateFrom(minISO);
        setDateTo(maxISO);
        setMinDateLimit(minISO);
        setMaxDateLimit(maxISO);
        const facets = await fetchMb51Facets('', meta.latestImport.id);
        if (!active) return;
        const toOpt = (xs: { id: string; text: string }[]) =>
          xs.map((x) => ({ id: x.id, text: x.text, lc: x.text.toLowerCase() }));
        setFacetVendors(toOpt(facets.vendors));
        setFacetGroups(toOpt(facets.groups));
        setFacetMaterials(toOpt(facets.materials));
        setFacetPlants(toOpt(facets.plants));
        setFacetMovements(toOpt(facets.movements));
        if (facets.totals) setFacetTotals(facets.totals);
        setShowUpload(false);
        setIsErrMsg(false);
        setLoadMsg('');
        setPage(1);
      } catch (error: unknown) {
        if (!active) return;
        const message = error instanceof Error ? error.message : 'Failed to query database';
        setLoadMsg(message);
        setIsErrMsg(true);
        setShowUpload(true);
      } finally {
        if (active) setLoading(false);
      }
    }
    void loadSavedData();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    setPage(1);
  }, [
    dateFrom,
    dateTo,
    selectedPlants,
    selectedVendors,
    selectedGroups,
    selectedMaterials,
    selectedMovements,
    searchQuery,
  ]);

  useEffect(() => {
    if (!latestImport) return;
    let active = true;
    void (async () => {
      try {
        // Keep table mounted on page flips; only full-screen load on first paint.
        setPageLoading(true);
        await refreshMovements();
        if (active) {
          setLoadMsg('');
          setIsErrMsg(false);
        }
      } catch (error: unknown) {
        if (!active) return;
        const message = error instanceof Error ? error.message : 'Failed to load movements';
        setLoadMsg(message);
        setIsErrMsg(true);
      } finally {
        if (active) setPageLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [
    latestImport,
    dateFrom,
    dateTo,
    page,
    selectedPlants,
    selectedVendors,
    selectedGroups,
    selectedMaterials,
    selectedMovements,
    searchQuery,
    refreshMovements,
  ]);

  const vendorOptions = facetVendors;
  const groupOptions = facetGroups;
  const matOptions = facetMaterials;
  const plantOptions = facetPlants;
  const movOptions = facetMovements;

  const discoverFacet = useCallback(
    (
      kind: 'vendors' | 'groups' | 'materials' | 'plants' | 'movements',
      item: OptionItem
    ) => {
      const setter =
        kind === 'vendors'
          ? setFacetVendors
          : kind === 'groups'
            ? setFacetGroups
            : kind === 'plants'
              ? setFacetPlants
              : kind === 'movements'
                ? setFacetMovements
                : setFacetMaterials;
      setter((prev) => {
        const i = prev.findIndex((x) => x.id === item.id);
        if (i < 0) return [...prev, item];
        if (prev[i].text === item.text) return prev;
        const next = prev.slice();
        next[i] = item;
        return next;
      });
    },
    []
  );

  const searchFacet = useCallback(
    (kind: 'vendors' | 'groups' | 'materials' | 'plants' | 'movements') =>
      async (q: string): Promise<OptionItem[]> => {
        const facets = await fetchMb51Facets(q, activeImportId, {
          fields: [kind],
          limit: 200,
        });
        const raw =
          kind === 'vendors'
            ? facets.vendors
            : kind === 'groups'
              ? facets.groups
              : kind === 'plants'
                ? facets.plants
                : kind === 'movements'
                  ? facets.movements
                  : facets.materials;
        return raw.map((x) => ({ id: x.id, text: x.text, lc: x.text.toLowerCase() }));
      },
    [activeImportId]
  );

  // Save imported rows to the database (chunked — same store as Aging report)
  const saveRowsToDatabase = useCallback(
    async (
      fileName: string,
      movementRows: MovementRow[],
      opts?: {
        appendToImportId?: string | null;
        manageLoading?: boolean;
        hideUpload?: boolean;
        forceNewImport?: boolean;
      }
    ) => {
      const manageLoading = opts?.manageLoading !== false;
      const hideUpload = opts?.hideUpload !== false;
      try {
        if (manageLoading) {
          setLoading(true);
          setIsErrMsg(false);
        }
        const meta = await saveMb51AgingRows(fileName, movementRows as Mb51AgingMovement[], {
          appendToImportId: opts?.appendToImportId,
          forceNewImport: opts?.forceNewImport ?? forceNewImport,
          onProgress: (saved, total) => {
            setLoadMsg(
              `Saving to database… ${saved.toLocaleString('en-IN')} / ${total.toLocaleString('en-IN')} rows`
            );
          },
        });
        selectImport(meta.id);
        setLatestImport(meta);
        const listed = await fetchMb51Meta(meta.id);
        setImports(listed.imports ?? []);
        setLoadMsg('Building aging snapshot…');
        const facets = await fetchMb51Facets('', meta.id);
        const toOpt = (xs: { id: string; text: string }[]) =>
          xs.map((x) => ({ id: x.id, text: x.text, lc: x.text.toLowerCase() }));
        setFacetVendors(toOpt(facets.vendors));
        setFacetGroups(toOpt(facets.groups));
        setFacetMaterials(toOpt(facets.materials));
        setFacetPlants(toOpt(facets.plants));
        setFacetMovements(toOpt(facets.movements));
        if (facets.totals) setFacetTotals(facets.totals);
        setPage(1);
        setLoadMsg(
          `Import has ${meta.rowCount.toLocaleString('en-IN')} rows (${meta.fileName}).`
        );
        setIsErrMsg(false);
        if (hideUpload) setShowUpload(false);
        return meta;
      } catch (error: unknown) {
        console.error(error);
        const message = error instanceof Error ? error.message : 'Database save failed';
        setLoadMsg(
          `Parsed file locally, but database save failed — data will be lost on reload. ${message}`
        );
        setIsErrMsg(true);
        throw error;
      } finally {
        if (manageLoading) setLoading(false);
      }
    },
    [forceNewImport, selectImport]
  );

  // Parse selected workbook sheets
  const processSheets = useCallback(
    (workbook: XLSX.WorkBook, sheetNames: string[], fileName: string) => {
      setLoadMsg('Processing sheet data…');
      setIsErrMsg(false);

      window.setTimeout(() => {
        try {
          const parsed = parseMb51Workbook(workbook, sheetNames);
          const output = parsed.rows as MovementRow[];
          const skipped =
            parsed.skippedBadDate + parsed.skippedBadQty + parsed.skippedBlankMat;

          if (!output.length) {
            setLoadMsg(formatMb51ParseFailure(parsed));
            setIsErrMsg(true);
            return;
          }

          setAvailableSheets([]);
          setSelectedSheets(new Set());
          setWbInstance(null);
          initFromRows(output);
          void saveRowsToDatabase(fileName, output);
          if (skipped) {
            setLoadMsg(
              `Parsed ${output.length.toLocaleString('en-IN')} rows; skipped ${skipped} invalid rows. Saving to database…`
            );
          }
        } catch (error: unknown) {
          console.error(error);
          const message = error instanceof Error ? error.message : 'Error processing sheets';
          setLoadMsg(`Processing failed: ${message}`);
          setIsErrMsg(true);
        }
      }, 30);
    },
    [initFromRows, saveRowsToDatabase]
  );

  const applyParsedUpload = useCallback(
    async (fileName: string, parsed: Awaited<ReturnType<typeof parseMb51Upload>>) => {
      if (!parsed.rows.length) {
        setLoadMsg(formatMb51ParseFailure(parsed));
        setIsErrMsg(true);
        return null;
      }
      setAvailableSheets([]);
      setSelectedSheets(new Set());
      setWbInstance(null);
      initFromRows(parsed.rows as MovementRow[]);
      return saveRowsToDatabase(fileName, parsed.rows as MovementRow[]);
    },
    [initFromRows, saveRowsToDatabase]
  );

  /** Several files at once: each becomes its own import (or all append when checkbox is on). */
  const importManyFiles = useCallback(
    async (files: File[]) => {
      setLoading(true);
      setIsErrMsg(false);
      setAvailableSheets([]);
      setSelectedSheets(new Set());
      setWbInstance(null);
      // Multi-file always grows the one overall import (one FIFO snapshot).
      let appendId: string | null = activeImportId;
      const errors: string[] = [];
      let lastMeta: Mb51AgingImportMeta | null = null;
      try {
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          setWorkbookFileName(file.name);
          setLoadMsg(`Reading ${i + 1}/${files.length}: ${file.name}…`);
          const buf = await file.arrayBuffer();
          const parsed = await parseMb51Upload(buf, {
            fileName: file.name,
            fileSize: file.size,
            onProgress: (m) => setLoadMsg(`${i + 1}/${files.length}: ${m}`),
          });
          if (!parsed.rows.length) {
            errors.push(`${file.name}: ${formatMb51ParseFailure(parsed)}`);
            continue;
          }
          initFromRows(parsed.rows as MovementRow[]);
          setLoadMsg(
            `Saving ${i + 1}/${files.length}: ${file.name} (${parsed.rows.length.toLocaleString('en-IN')} rows)…`
          );
          lastMeta = await saveRowsToDatabase(file.name, parsed.rows as MovementRow[], {
            appendToImportId: appendId,
            manageLoading: false,
            hideUpload: false,
            forceNewImport: false,
          });
          appendId = lastMeta.id;
        }
        if (!lastMeta) {
          setLoadMsg(errors.join('; ') || 'No files imported');
          setIsErrMsg(true);
          return;
        }
        setShowUpload(false);
        setLoadMsg(
          errors.length
            ? `Imported ${files.length - errors.length} of ${files.length} files. ${errors.join('; ')}`
            : `Imported ${files.length} file${files.length === 1 ? '' : 's'}.`
        );
        setIsErrMsg(errors.length > 0);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Multi-file import failed';
        setLoadMsg(message);
        setIsErrMsg(true);
      } finally {
        setLoading(false);
      }
    },
    [activeImportId, initFromRows, saveRowsToDatabase]
  );

  // Read an Excel/CSV file in the browser (sheet picker when one multi-sheet workbook)
  const handleFile = (file: File) => {
    setWorkbookFileName(file.name);
    setLoadMsg(`Reading ${file.name} … please wait`);
    setIsErrMsg(false);
    setAvailableSheets([]);
    setSelectedSheets(new Set());

    const lower = file.name.toLowerCase();
    const hugeOoxml =
      (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) &&
      file.size >= MB51_XLSX_ZIP_FALLBACK_BYTES;

    void (async () => {
      const buf = await file.arrayBuffer();
      if (hugeOoxml) {
        setLoading(true);
        try {
          const parsed = await parseMb51XlsxZip(buf, { onProgress: setLoadMsg });
          await applyParsedUpload(file.name, parsed);
        } finally {
          setLoading(false);
        }
        return;
      }

      const workbook = XLSX.read(new Uint8Array(buf), {
        type: 'array',
        cellDates: true,
        raw: true,
      });
      setWbInstance(workbook);
      const names = listLoadedSheetNames(workbook);
      if (names.length === 1) {
        processSheets(workbook, names, file.name);
        return;
      }
      if (names.length > 1) {
        const list: SheetOption[] = names.map((sheetName) => {
          const worksheet = workbook.Sheets[sheetName];
          const range = worksheet?.['!ref'] ? XLSX.utils.decode_range(worksheet['!ref']) : null;
          return { name: sheetName, rowCount: range ? Math.max(0, range.e.r) : 0 };
        });
        setAvailableSheets(list);
        const defaultSelection = new Set<string>();
        const largest = list.find((sheet) => sheet.rowCount > 5);
        if (largest) defaultSelection.add(largest.name);
        else if (list[0]) defaultSelection.add(list[0].name);
        setSelectedSheets(defaultSelection);
        setLoadMsg(`Workbook contains ${list.length} sheets. Choose which ones to load:`);
        return;
      }

      // Ghost tabs / SheetJS empty — stream zip (or CSV already failed above)
      setLoading(true);
      try {
        const parsed = await parseMb51Upload(buf, {
          fileName: file.name,
          fileSize: file.size,
          onProgress: setLoadMsg,
        });
        await applyParsedUpload(file.name, parsed);
      } finally {
        setLoading(false);
      }
    })().catch((error: unknown) => {
      console.error(error);
      const message = error instanceof Error ? error.message : 'Failed to parse file';
      setLoadMsg(`Failed to parse: ${message}`);
      setIsErrMsg(true);
      setLoading(false);
    });
  };

  const handleFiles = (list: FileList | File[] | null) => {
    const files = pickMb51Files(list);
    if (!files.length) {
      setLoadMsg('Select .xlsx / .xls / .csv MB51 export files.');
      setIsErrMsg(true);
      return;
    }
    if (files.length === 1) handleFile(files[0]);
    else void importManyFiles(files);
  };

  const handleResetFilters = () => {
    setSelectedVendors(new Set());
    setSelectedGroups(new Set());
    setSelectedMaterials(new Set());
    setSelectedPlants(new Set());
    setSelectedMovements(new Set());
    setSearchQuery('');
    if (minDateLimit) setDateFrom(minDateLimit);
    if (maxDateLimit) setDateTo(maxDateLimit);
    setPage(1);
  };

  // Server returns the current page + KPIs for the active filter set
  const sortedRows = rows;
  const kpis = {
    totalCount,
    filteredCount: serverKpis.filteredCount,
    netQty: serverKpis.netQty,
    receiptQty: serverKpis.receiptQty,
    issueQty: serverKpis.issueQty,
    uniqueMaterials: serverKpis.uniqueMaterials,
    uniqueVendors: serverKpis.uniqueVendors,
    uniquePlants: serverKpis.uniquePlants,
  };

  // Pagination
  const totalPages = Math.max(1, Math.ceil(kpis.filteredCount / PAGE_SIZE) || 1);
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const pagedRows = sortedRows;

  const handleSort = (key: string) => {
    if (sortKey === key) setSortDir((direction) => -direction);
    else {
      setSortKey(key);
      setSortDir(key === 'q' || key === 'd' ? -1 : 1);
    }
  };

  const sortArrow = (key: string) =>
    sortKey === key ? <span className="ar">{sortDir > 0 ? ' ▲' : ' ▼'}</span> : null;

  // Export current page as XLSX
  const exportXls = () => {
    const target = sortedRows;
    if (!target.length) return;

    const aoa: (string | number)[][] = [
      ['MB51 Material Movements Data'],
      ['Total exported rows', target.length, 'Posting date range', dateFrom || '–', 'to', dateTo || '–'],
      [],
      [
        'Seq #', 'Posting Date', 'Plant', 'Material Document', 'Movement Type', 'Movement Text', 'Call No',
        'Material Code', 'Material Description', 'Material Group', 'Quantity', 'UoM', 'Vendor Code', 'SAP Vendor Name',
      ],
    ];

    target.forEach((row, index) => {
      aoa.push([
        index + 1, serialToDMY(row.d), row.mv, row.dc, row.mt, row.mtx, row.tx, row.m, row.md, row.g,
        row.q, row.u, row.v, row.vn,
      ]);
    });

    const worksheet = XLSX.utils.aoa_to_sheet(aoa);
    worksheet['!cols'] = [
      { wch: 8 }, { wch: 14 }, { wch: 10 }, { wch: 16 }, { wch: 14 }, { wch: 24 }, { wch: 18 },
      { wch: 16 }, { wch: 36 }, { wch: 16 }, { wch: 14 }, { wch: 8 }, { wch: 14 }, { wch: 32 },
    ];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Movements');
    XLSX.writeFile(workbook, 'MB51_Filtered_Movements.xlsx');
  };

  const [exportingAll, setExportingAll] = useState(false);
  const exportAllCsv = async () => {
    if (exportingAll) return;
    setExportingAll(true);
    try {
      await downloadMb51MovementsCsv({
        importId: activeImportId,
        dateFrom: dateToSerial(dateFrom),
        dateTo: dateToSerial(dateTo),
        plants: [...selectedPlants],
        vendors: [...selectedVendors],
        groups: [...selectedGroups],
        materials: [...selectedMaterials],
        movements: [...selectedMovements],
        q: searchQuery,
        onProgress: (msg) => setLoadMsg(msg),
      });
      feedback.actionSuccess('CSV export started / saved');
    } catch (err) {
      feedback.actionFailed(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExportingAll(false);
      setLoadMsg('');
    }
  };

  return (
    <div className="mb51-root h-full min-h-0 min-w-0 w-full flex-1 overflow-hidden">
      <header>
        <div>
          <h1>MB51 Material Movements Data (Tabular)</h1>
          <div className="sub">
            Overall MB51 movements&nbsp;|&nbsp;One combined dataset
            {latestImport?.importedAt && (
              <span>
                {' '}&bull; {latestImport.rowCount.toLocaleString('en-IN')} records
                {' '}&bull; Imported: {new Date(latestImport.importedAt).toLocaleDateString()}
              </span>
            )}
          </div>
        </div>
        <div className="spacer" />
        <div className="header-actions">
          <Link href="/report/mb51-aging" className="btn sec">Aging Report (FIFO)</Link>
          <span className="btn current-view">Movements Table</span>
          {(rows.length > 0 || imports.length > 0) && (
            <button type="button" className="btn sec" onClick={() => setShowUpload((visible) => !visible)}>
              {showUpload ? 'Back to table' : 'Load another file'}
            </button>
          )}
        </div>
      </header>

      <main>
        {(loading || (pageLoading && rows.length === 0)) && (
          <div className="card loading-card">
            <b>{loadMsg || 'Loading data…'}</b>
          </div>
        )}

        {!loading && loadMsg && !(showUpload && rows.length === 0) && (
          <div className={`card ${isErrMsg ? 'status-err' : 'status-ok'}`}>
            <div className={`msg ${isErrMsg ? 'err' : ''}`}>{loadMsg}</div>
          </div>
        )}

        {showUpload && (
          <div className="card" id="upCard">
            <div
              className={`drop ${isDragging ? 'over' : ''}`}
              onDragOver={(event) => { event.preventDefault(); setIsDragging(true); }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setIsDragging(false);
                handleFiles(event.dataTransfer.files);
              }}
            >
              <b>Select or drop one or more MB51 exports (.xlsx / .xls / .csv)</b>
              <div className="msg">
                Required: Posting Date, Material, Quantity (or Qty in unit of entry). Optional: Plant,
                Material Document, description, group, UoM, Supplier, Movement Type, Call No. Files merge
                into the overall dataset; one FIFO snapshot is rebuilt (cross-file duplicates skipped; same-file duplicates kept).
              </div>
              <p style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn sec"
                  disabled={loading}
                  onClick={() => downloadMb51TemplateCsv('sap')}
                >
                  Template: SAP Quantity
                </button>
                <button
                  type="button"
                  className="btn sec"
                  disabled={loading}
                  onClick={() => downloadMb51TemplateCsv('qty-entry')}
                >
                  Template: Qty in unit of entry
                </button>
              </p>
              <p>
                <input
                  type="file"
                  id="file"
                  accept=".xlsx,.xlsm,.xls,.csv"
                  multiple
                  disabled={loading}
                  onChange={(event) => {
                    handleFiles(event.target.files);
                    event.currentTarget.value = '';
                  }}
                />
              </p>
              {imports.length > 0 && (
                <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={forceNewImport}
                    onChange={(e) => setForceNewImport(e.target.checked)}
                  />
                  Start a separate import instead of growing the overall dataset (not recommended)
                </label>
              )}

              {availableSheets.length > 0 && (
                <div className="sheets">
                  <div className="sheet-heading"><b>Sheets to include:</b></div>
                  {availableSheets.map((sheet) => (
                    <label key={sheet.name}>
                      <input
                        type="checkbox"
                        checked={selectedSheets.has(sheet.name)}
                        onChange={(event) => {
                          const next = new Set(selectedSheets);
                          if (event.target.checked) next.add(sheet.name);
                          else next.delete(sheet.name);
                          setSelectedSheets(next);
                        }}
                      />{' '}
                      {sheet.name} <small>({sheet.rowCount} rows)</small>
                    </label>
                  ))}
                  <div className="sheet-load">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        if (!selectedSheets.size) {
                          setLoadMsg('Select at least one sheet.');
                          setIsErrMsg(true);
                          return;
                        }
                        if (wbInstance) processSheets(wbInstance, [...selectedSheets], workbookFileName);
                      }}
                    >
                      Load selected sheets
                    </button>
                  </div>
                </div>
              )}
              {loadMsg && <div className={`msg ${isErrMsg ? 'err' : ''}`}>{loadMsg}</div>}
            </div>
          </div>
        )}

        {!loading && rows.length > 0 && (
          <div id="app">
            <div className="card filters-card">
              <div className="filters">
                <div className="f">
                  <label htmlFor="date-from">Posting date from</label>
                  <input id="date-from" type="date" value={dateFrom} min={minDateLimit} max={maxDateLimit}
                    onChange={(event) => { setDateFrom(event.target.value); setPage(1); }} />
                </div>
                <div className="f">
                  <label htmlFor="date-to">Posting date to</label>
                  <input id="date-to" type="date" value={dateTo} min={minDateLimit} max={maxDateLimit}
                    onChange={(event) => { setDateTo(event.target.value); setPage(1); }} />
                </div>
                <div className="f">
                  <label>Vendor code - Vendor name</label>
                  <MultiSelectDropdown
                    label="vendors"
                    items={vendorOptions}
                    selected={selectedVendors}
                    totalCount={facetTotals.vendors}
                    loadOptions={searchFacet('vendors')}
                    onDiscover={(item) => discoverFacet('vendors', item)}
                    onChange={(selection) => { setSelectedVendors(selection); setPage(1); }}
                  />
                </div>
                <div className="f">
                  <label>Material group</label>
                  <MultiSelectDropdown
                    label="groups"
                    items={groupOptions}
                    selected={selectedGroups}
                    totalCount={facetTotals.groups}
                    loadOptions={searchFacet('groups')}
                    onDiscover={(item) => discoverFacet('groups', item)}
                    onChange={(selection) => { setSelectedGroups(selection); setPage(1); }}
                  />
                </div>
                <div className="f">
                  <label>Material code - description</label>
                  <MultiSelectDropdown
                    label="materials"
                    items={matOptions}
                    selected={selectedMaterials}
                    totalCount={facetTotals.materials}
                    loadOptions={searchFacet('materials')}
                    onDiscover={(item) => discoverFacet('materials', item)}
                    onChange={(selection) => { setSelectedMaterials(selection); setPage(1); }}
                  />
                </div>
                <div className="f">
                  <label>Plant</label>
                  <MultiSelectDropdown
                    label="plants"
                    items={plantOptions}
                    selected={selectedPlants}
                    totalCount={facetTotals.plants}
                    loadOptions={searchFacet('plants')}
                    onDiscover={(item) => discoverFacet('plants', item)}
                    onChange={(selection) => { setSelectedPlants(selection); setPage(1); }}
                  />
                </div>
                <div className="f">
                  <label>Movement type</label>
                  <MultiSelectDropdown
                    label="movement types"
                    items={movOptions}
                    selected={selectedMovements}
                    totalCount={facetTotals.movements}
                    loadOptions={searchFacet('movements')}
                    onDiscover={(item) => discoverFacet('movements', item)}
                    onChange={(selection) => { setSelectedMovements(selection); setPage(1); }}
                  />
                </div>
                <div className="f">
                  <label htmlFor="table-search">Search in table</label>
                  <input id="table-search" type="text" placeholder="Search material, doc, vendor, plant, call no…" value={searchQuery}
                    onChange={(event) => { setSearchQuery(event.target.value); setPage(1); }} />
                </div>
                <div className="actions">
                  <button type="button" className="btn sec" onClick={handleResetFilters}>Reset</button>
                  <button type="button" className="btn sec" onClick={() => exportXls()}>Export View</button>
                  <button
                    type="button"
                    className="btn"
                    disabled={exportingAll}
                    onClick={() => void exportAllCsv()}
                  >
                    {exportingAll ? 'Exporting…' : 'Export All'}
                  </button>
                </div>
              </div>
            </div>

            <div className="card kpis-card">
              <div className="kpis">
                <div className="kpi" style={{ '--c': '#0b5cab' } as React.CSSProperties}>
                  <div className="l">Filtered Rows</div>
                  <div className="v">{kpis.filteredCount.toLocaleString('en-IN')}</div>
                  <div className="p">{((kpis.filteredCount / Math.max(1, kpis.totalCount)) * 100).toFixed(1)}% of {kpis.totalCount.toLocaleString('en-IN')}</div>
                </div>
                <div className="kpi" style={{ '--c': '#1e8e5a' } as React.CSSProperties}>
                  <div className="l">Net Quantity</div><div className="v">{fmtQty(kpis.netQty)}</div><div className="p">Balance in filtered scope</div>
                </div>
                <div className="kpi" style={{ '--c': '#2e9e6b' } as React.CSSProperties}>
                  <div className="l">Receipts Qty (+)</div><div className="v">{fmtQty(kpis.receiptQty)}</div><div className="p">Total incoming stock</div>
                </div>
                <div className="kpi" style={{ '--c': '#c0392b' } as React.CSSProperties}>
                  <div className="l">Issues Qty (−)</div><div className="v" style={{ color: 'var(--neg)' }}>{fmtQty(kpis.issueQty)}</div><div className="p">Total issued/consumed</div>
                </div>
                <div className="kpi" style={{ '--c': '#f2b01e' } as React.CSSProperties}>
                  <div className="l">Distinct Materials</div><div className="v">{kpis.uniqueMaterials.toLocaleString('en-IN')}</div><div className="p">In current view</div>
                </div>
                <div className="kpi" style={{ '--c': '#7cb342' } as React.CSSProperties}>
                  <div className="l">Distinct Vendors</div><div className="v">{kpis.uniqueVendors.toLocaleString('en-IN')}</div><div className="p">In current view</div>
                </div>
                <div className="kpi" style={{ '--c': '#8e1f2f' } as React.CSSProperties}>
                  <div className="l">Distinct Plants</div><div className="v">{kpis.uniquePlants.toLocaleString('en-IN')}</div><div className="p">In current view</div>
                </div>
              </div>
            </div>

            <div className="card table-card">
              <div className="meta">
                <span>
                  Movements: <b>{kpis.filteredCount.toLocaleString('en-IN')}</b>
                </span>
                <span>
                  Net Qty: <b>{fmtQty(kpis.netQty)}</b>
                </span>
              </div>

              {pageLoading && (
                <div className="page-loading" role="status" aria-live="polite">
                  Loading data…
                </div>
              )}
              <div className={`tw${pageLoading ? ' is-paging' : ''}`} aria-busy={pageLoading}>
                <table>
                  <thead>
                    <tr>
                      <th onClick={() => handleSort('s')}># {sortArrow('s')}</th>
                      <th onClick={() => handleSort('d')}>Posting Date {sortArrow('d')}</th>
                      <th onClick={() => handleSort('mv')}>Plant {sortArrow('mv')}</th>
                      <th onClick={() => handleSort('dc')}>Material Doc {sortArrow('dc')}</th>
                      <th onClick={() => handleSort('mt')}>Mov. Type {sortArrow('mt')}</th>
                      <th onClick={() => handleSort('mtx')}>Movement Text {sortArrow('mtx')}</th>
                      <th onClick={() => handleSort('tx')}>Call No {sortArrow('tx')}</th>
                      <th onClick={() => handleSort('m')}>Material {sortArrow('m')}</th>
                      <th onClick={() => handleSort('md')}>Description {sortArrow('md')}</th>
                      <th onClick={() => handleSort('g')}>Group {sortArrow('g')}</th>
                      <th className="n" onClick={() => handleSort('q')}>Quantity {sortArrow('q')}</th>
                      <th>UoM</th>
                      <th onClick={() => handleSort('v')}>Vendor {sortArrow('v')}</th>
                      <th onClick={() => handleSort('vn')}>SAP Vendor Name {sortArrow('vn')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedRows.length > 0 ? pagedRows.map((row, index) => (
                      <tr key={`${row.s}-${index}`}>
                        <td className="row-number">{((currentPage - 1) * PAGE_SIZE + index + 1).toLocaleString('en-IN')}</td>
                        <td>{serialToDMY(row.d)}</td>
                        <td><b>{row.mv}</b></td>
                        <td className="document-number">{row.dc}</td>
                        <td><span className="badge">{row.mt}</span></td>
                        <td className="truncate movement-text" title={row.mtx}>{row.mtx}</td>
                        <td className="truncate item-text" title={row.tx}>{row.tx}</td>
                        <td><b className="material-code">{row.m}</b></td>
                        <td className="truncate description-text" title={row.md}>{row.md}</td>
                        <td>{row.g}</td>
                        <td className={`n ${row.q < 0 ? 'neg' : ''}`}>{fmtQty(row.q)}</td>
                        <td>{row.u}</td>
                        <td>{row.v}</td>
                        <td className="truncate vendor-name" title={row.vn}>{row.vn}</td>
                      </tr>
                    )) : (
                      <tr><td colSpan={14} className="empty">No movements match the selected filters.</td></tr>
                    )}
                  </tbody>
                  {pagedRows.length > 0 && (
                    <tfoot>
                      <tr>
                        <td colSpan={10}>Total Filtered ({sortedRows.length.toLocaleString('en-IN')} rows)</td>
                        <td className="n">{fmtQty(kpis.netQty)}</td>
                        <td colSpan={3} />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>

              {(pagedRows.length > 0 || pageLoading) && (
                <div className="pager">
                  <span>
                    {pageLoading
                      ? `Loading page ${currentPage} of ${totalPages}…`
                      : `Page ${currentPage} of ${totalPages} · showing ${pagedRows.length.toLocaleString('en-IN')} of ${kpis.filteredCount.toLocaleString('en-IN')} rows`}
                  </span>
                  <div className="pager-btns">
                    <button
                      type="button"
                      className="btn sec"
                      disabled={pageLoading || currentPage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      Prev
                    </button>
                    <button
                      type="button"
                      className="btn sec"
                      disabled={pageLoading || currentPage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Filters/multiselect must be global — MultiSelect is a child component and scoped jsx never reaches it. */}
      <style jsx global>{`
        .mb51-root .filters {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
          gap: 6px 8px;
          align-items: end;
        }
        .mb51-root .f label {
          display: block;
          font-size: 11px;
          font-weight: 600;
          color: var(--muted);
          text-transform: uppercase;
          letter-spacing: 0.04em;
          margin-bottom: 3px;
        }
        .mb51-root .filters input[type='date'],
        .mb51-root .filters select,
        .mb51-root .filters .ms-btn,
        .mb51-root .filters input[type='text'] {
          width: 100%;
          height: 28px;
          border: 1px solid #c5cdd7;
          border-radius: 5px;
          padding: 0 6px;
          background: #fff;
          font: inherit;
          font-size: 12px;
          color: var(--ink);
        }
        .mb51-root .filters input:focus,
        .mb51-root .filters select:focus,
        .mb51-root .filters .ms-btn:focus {
          outline: 2px solid #86b6e8;
          outline-offset: 0;
        }
        .mb51-root .import-pick {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 12px;
          color: #dbe7f5;
        }
        .mb51-root .import-pick select {
          max-width: min(360px, 42vw);
          height: 28px;
          border: 1px solid #7ea0c4;
          border-radius: 5px;
          padding: 0 6px;
          background: #0a4a8c;
          color: #fff;
          font: inherit;
          font-size: 12px;
        }
        .mb51-root .filters .actions {
          display: flex;
          gap: 8px;
          align-items: end;
          flex-wrap: nowrap;
          /* Full filter row — a single grid cell is too narrow for 3 buttons. */
          grid-column: 1 / -1;
        }
        .mb51-root .filters .actions .btn {
          height: 28px;
          min-height: 28px;
          padding: 0 10px;
          font-size: 12px;
          flex: 0 0 auto;
        }
        .mb51-root .ms {
          position: relative;
        }
        .mb51-root .ms-btn {
          text-align: left;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
        }
        .mb51-root .ms-btn span.t {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .mb51-root .ms-btn::after {
          content: '▾';
          color: var(--muted);
        }
        .mb51-root .ms-pop {
          position: absolute;
          z-index: 50;
          top: 32px;
          left: 0;
          min-width: 100%;
          width: max(100%, 320px);
          max-width: min(420px, 92vw);
          background: #fff;
          border: 1px solid #b7c2cf;
          border-radius: 6px;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
        }
        .mb51-root .ms-top {
          padding: 6px;
          border-bottom: 1px solid var(--line);
          display: flex;
          gap: 6px;
        }
        .mb51-root .ms-top input {
          flex: 1;
          min-width: 70px;
        }
        .mb51-root .ms-top button {
          border: 1px solid #c5cdd7;
          background: #f7f9fb;
          border-radius: 5px;
          padding: 0 8px;
          cursor: pointer;
          font: inherit;
          font-size: 11px;
          white-space: nowrap;
        }
        .mb51-root .ms-list {
          max-height: 260px;
          overflow: auto;
        }
        .mb51-root .ms-item {
          display: flex;
          gap: 8px;
          align-items: center;
          padding: 4px 10px;
          cursor: pointer;
        }
        .mb51-root .ms-item:hover {
          background: var(--accent);
        }
        .mb51-root .ms-item input {
          margin: 0;
        }
        .mb51-root .ms-foot {
          padding: 4px 10px;
          font-size: 11px;
          color: var(--muted);
          border-top: 1px solid var(--line);
        }
        @media (max-width: 900px) {
          .mb51-root .filters {
            grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
          }
        }
        @media (max-width: 520px) {
          .mb51-root .ms-pop {
            width: min(380px, 90vw);
          }
        }
      `}</style>
      <style jsx>{`
        .mb51-root {
          --bg: #f4f6f9; --card: #fff; --ink: #1c2733; --muted: #64748b;
          --line: #dde3ea; --brand: #0b5cab; --brand-d: #084580; --accent: #e8f1fb;
          --neg: #c0392b; --ok: #1e8e5a;
          margin: 0; font: 13px/1.4 'Segoe UI', Roboto, Arial, sans-serif;
          background: var(--bg); color: var(--ink);
          display: flex;
          flex-direction: column;
          min-height: 0;
        }
        header {
          background: var(--brand-d); color: #fff; padding: 8px 12px;
          display: flex; align-items: center; gap: 16px; flex-wrap: wrap; flex-shrink: 0;
        }
        header h1 { font-size: 18px; margin: 0; font-weight: 600; }
        header .sub { opacity: .8; font-size: 12px; }
        header .spacer { flex: 1; }
        .header-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
        main {
          flex: 1 1 0;
          min-height: 0;
          min-width: 0;
          max-width: 100%;
          margin: 0;
          padding: 8px 12px;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
        #app {
          flex: 1 1 0;
          min-height: 0;
          min-width: 0;
          max-width: 100%;
          display: flex;
          flex-direction: column;
          gap: 0;
          overflow: hidden;
        }
        .card {
          background: var(--card);
          border: 1px solid var(--line);
          border-radius: 6px;
          padding: 8px 10px;
          margin-bottom: 8px;
          min-width: 0;
          max-width: 100%;
          flex-shrink: 0;
        }
        .card.table-card {
          display: flex;
          flex-direction: column;
          flex: 1 1 0;
          min-height: 0;
          margin-bottom: 0;
          overflow: hidden;
        }
        .loading-card { text-align: center; padding: 24px; }
        .page-loading {
          flex-shrink: 0;
          padding: 6px 10px;
          margin-bottom: 6px;
          font-size: 13px;
          font-weight: 600;
          color: #1d4f7a;
          background: #eef5fb;
          border: 1px solid #c5d8ea;
          border-radius: 6px;
        }
        .tw {
          flex: 1 1 0;
          min-height: 10rem;
          min-width: 0;
          width: 100%;
          overflow-x: auto;
          overflow-y: auto;
          overscroll-behavior: contain;
          border: 1px solid var(--line);
          border-radius: 6px;
          scrollbar-width: thin;
          scrollbar-color: #5f82a8 #e9eef4;
        }
        .tw::-webkit-scrollbar { width: 10px; height: 10px; }
        .tw::-webkit-scrollbar-track { background: #e9eef4; }
        .tw::-webkit-scrollbar-thumb {
          background: #5f82a8;
          border-radius: 5px;
          border: 2px solid #e9eef4;
        }
        .tw::-webkit-scrollbar-thumb:hover { background: #3f6a94; }
        .tw.is-paging { opacity: 0.45; pointer-events: none; }
        .pager {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-shrink: 0;
          padding-top: 6px;
          font-size: 12px;
          color: var(--muted);
        }
        .pager-btns { display: flex; gap: 6px; }
        .pager .btn { height: 28px; padding: 0 10px; font-size: 12px; }
        .btn {
          white-space: nowrap; height: 28px; min-height: 28px; padding: 0 10px;
          border-radius: 5px; border: 1px solid var(--brand); background: var(--brand);
          color: #fff; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
          display: inline-flex; align-items: center; justify-content: center; text-decoration: none;
        }
        .btn:hover { background: var(--brand-d); }
        .btn.sec { background: #fff; color: var(--brand); }
        .btn.sec:hover { background: var(--accent); }
        .btn[disabled] { opacity: .5; cursor: not-allowed; }
        .current-view { cursor: default; }
        .current-view:hover { background: var(--brand); }
        .badge { display: inline-block; background: #eef4fb; color: #0b5cab; border: 1px solid #cfe0f5; border-radius: 4px; padding: 1px 6px; font-weight: 600; font-size: 11px; }
        .drop { border: 2px dashed #9db4cc; border-radius: 8px; padding: 28px; text-align: center; background: #fafcfe; }
        .drop.over { background: var(--accent); border-color: var(--brand); }
        .drop > b { font-size: 15px; }
        .sheets { display: flex; gap: 10px 14px; flex-wrap: wrap; margin-top: 10px; justify-content: center; align-items: center; }
        .sheet-heading, .sheet-load { width: 100%; }
        .sheet-load { margin-top: 8px; }
        .sheets label { display: inline-flex; align-items: center; gap: 4px; }
        .msg { margin-top: 8px; color: var(--muted); }
        .err { color: var(--neg); }
        .status-ok { background: #f3faf6; }
        .status-err { background: #fdf2f1; border-color: var(--neg); }
        .status-ok .msg, .status-err .msg { margin-top: 0; }
        .kpis { display: grid; grid-template-columns: repeat(7, minmax(120px, 1fr)); gap: 8px; }
        .kpi { min-width: 0; border: 1px solid var(--line); border-radius: 7px; padding: 8px 10px; background: #fff; border-top: 4px solid var(--c); }
        .kpi .l { font-size: 11px; color: var(--muted); font-weight: 600; }
        .kpi .v { font-size: 18px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
        .kpi .p { font-size: 11px; color: var(--muted); }
        .meta {
          display: flex; gap: 14px; flex-wrap: wrap; color: var(--muted);
          font-size: 11px; margin-bottom: 6px; flex-shrink: 0;
        }
        .meta b { color: var(--ink); }
        .tw table { border-collapse: separate; border-spacing: 0; width: 100%; font-variant-numeric: tabular-nums; }
        .tw th, .tw td { padding: 5px 9px; border-bottom: 1px solid #edf0f4; white-space: nowrap; }
        .tw thead th {
          position: sticky; top: 0; background: #eaf0f7; z-index: 2; text-align: left;
          font-size: 12px; cursor: pointer; user-select: none; border-bottom: 2px solid #b9c7d8;
        }
        .tw thead th.n { text-align: right; }
        .tw thead th:hover { background: #dce7f4; }
        .tw thead th .ar { opacity: .7; font-size: 10px; margin-left: 3px; }
        .tw td.n { text-align: right; font-weight: 600; }
        .tw td.neg { color: var(--neg); }
        .tw tbody tr:hover td { background: #f3f8fe; }
        .tw tfoot td { position: sticky; bottom: 0; background: #eaf0f7; font-weight: 700; border-top: 2px solid #b9c7d8; }
        .row-number { color: var(--muted); font-size: 11px; }
        .document-number { font-family: monospace; font-size: 12px; }
        .material-code { color: var(--brand); }
        .truncate { overflow: hidden; text-overflow: ellipsis; }
        .movement-text { max-width: 220px; }
        .item-text { max-width: 160px; }
        .description-text { max-width: 320px; }
        .vendor-name { max-width: 240px; }
        .empty { padding: 40px; text-align: center; color: var(--muted); }
        @media (max-width: 1400px) { .kpis { grid-template-columns: repeat(4, minmax(120px, 1fr)); } }
        @media (max-width: 900px) {
          main { padding: 10px; }
          header { padding: 12px; }
          .kpis { grid-template-columns: repeat(2, minmax(120px, 1fr)); }
          .tw { height: min(65vh, calc(100dvh - 300px)); max-height: min(65vh, calc(100dvh - 300px)); }
        }
        @media (max-width: 520px) { .kpis { grid-template-columns: 1fr 1fr; } .drop { padding: 18px 10px; } }
      `}</style>
    </div>
  );
}
