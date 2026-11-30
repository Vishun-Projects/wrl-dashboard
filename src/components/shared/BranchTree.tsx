'use client';

import React, { useMemo } from 'react';
import {
  buildVisibleBranchIds,
  collectDescendantIds,
  type BranchOffice,
} from './branch-tree-helpers';

export type { BranchOffice };
export { collectDescendantIds, idsForSelectAllMatching } from './branch-tree-helpers';

interface Props {
  offices: BranchOffice[];
  selectedIds: string[];
  setSelectedIds: (ids: string[]) => void;
  single?: boolean;
  search?: string;
  /** When true, only selected nodes (plus ancestors for tree context) are shown. */
  onlySelected?: boolean;
}

export default function BranchTree({
  offices,
  selectedIds,
  setSelectedIds,
  single = false,
  search = '',
  onlySelected = false,
}: Props) {
  const normalizedSelectedIds = Array.isArray(selectedIds)
    ? selectedIds.map(String)
    : selectedIds
      ? [String(selectedIds)]
      : [];
  const selectedSet = useMemo(() => new Set(normalizedSelectedIds), [normalizedSelectedIds]);

  const childrenMap = useMemo(() => {
    const map = new Map<string, string[]>();
    offices.forEach((o) => {
      const parentId = String(o.nunder || '0');
      if (!map.has(parentId)) map.set(parentId, []);
      map.get(parentId)!.push(String(o.ncode));
    });
    return map;
  }, [offices]);

  const searchVisibleIds = useMemo(
    () => buildVisibleBranchIds(offices, search),
    [offices, search]
  );

  const onlySelectedIds = useMemo(() => {
    if (!onlySelected) return null;
    if (selectedSet.size === 0) return new Set<string>();
    const ids = new Set<string>(selectedSet);
    const officeMap = new Map(offices.map((o) => [String(o.ncode), o]));
    for (const id of selectedSet) {
      let cur = officeMap.get(id);
      while (cur && cur.nunder && String(cur.nunder) !== '0') {
        const parentId = String(cur.nunder);
        ids.add(parentId);
        cur = officeMap.get(parentId);
      }
    }
    return ids;
  }, [onlySelected, selectedSet, offices]);

  const visibleIds = useMemo(() => {
    if (searchVisibleIds && onlySelectedIds) {
      const both = new Set<string>();
      for (const id of searchVisibleIds) {
        if (onlySelectedIds.has(id)) both.add(id);
      }
      return both;
    }
    return searchVisibleIds ?? onlySelectedIds;
  }, [searchVisibleIds, onlySelectedIds]);

  // Bottom-up: parent is indeterminate when some (but not all) descendants are selected.
  const selectionState = useMemo(() => {
    const state = new Map<string, 'none' | 'some' | 'all'>();
    const visit = (id: string): 'none' | 'some' | 'all' => {
      const kids = childrenMap.get(id) || [];
      if (kids.length === 0) {
        const s = selectedSet.has(id) ? 'all' : 'none';
        state.set(id, s);
        return s;
      }
      let allCount = 0;
      let some = false;
      for (const kid of kids) {
        const ks = visit(kid);
        if (ks === 'all') allCount += 1;
        else if (ks === 'some') some = true;
      }
      let s: 'none' | 'some' | 'all';
      if (some || (allCount > 0 && allCount < kids.length)) s = 'some';
      else if (allCount === kids.length && selectedSet.has(id)) s = 'all';
      else if (allCount > 0 || selectedSet.has(id)) s = 'some';
      else s = 'none';
      state.set(id, s);
      return s;
    };
    for (const o of offices) {
      const pId = String(o.nunder || '0');
      if (pId === '0' || !offices.some((parent) => String(parent.ncode) === pId)) {
        visit(String(o.ncode));
      }
    }
    return state;
  }, [childrenMap, offices, selectedSet]);

  const buildTree = (parentId: string | null, level = 0): React.ReactNode[] => {
    return offices
      .filter((o) => {
        if (parentId !== null) {
          return String(o.nunder || '0') === parentId;
        }
        const pId = String(o.nunder || '0');
        return pId === '0' || !offices.some((parent) => String(parent.ncode) === pId);
      })
      .filter((o) => visibleIds === null || visibleIds.has(String(o.ncode)))
      .map((o) => {
        const id = String(o.ncode);
        const isSelected = selectedSet.has(id);
        const state = selectionState.get(id) ?? (isSelected ? 'all' : 'none');
        const indeterminate = state === 'some';

        return [
          <label
            key={id}
            className="flex items-center gap-2 px-3 py-1.5 hover:bg-bg-soft rounded cursor-pointer transition-colors group"
          >
            <div style={{ width: `${level * 14}px` }} className="flex-shrink-0" />
            <input
              type="checkbox"
              className="w-3.5 h-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900 flex-shrink-0"
              checked={isSelected}
              ref={(el) => {
                if (el) el.indeterminate = indeterminate;
              }}
              onChange={(e) => {
                if (single) {
                  setSelectedIds(e.target.checked ? [id] : []);
                  return;
                }
                if (e.target.checked) {
                  const allToAdd = collectDescendantIds(offices, id);
                  setSelectedIds(Array.from(new Set([...normalizedSelectedIds, ...allToAdd])));
                } else {
                  const allToRemove = new Set(collectDescendantIds(offices, id));
                  setSelectedIds(normalizedSelectedIds.filter((i) => !allToRemove.has(i)));
                }
              }}
            />
            <span
              className={`text-[12px] min-w-0 truncate ${
                isSelected || indeterminate
                  ? 'text-slate-900 font-medium'
                  : 'text-slate-600 font-normal'
              } group-hover:text-slate-900`}
              title={o.vcompanyname}
            >
              {o.vcompanyname}
            </span>
            <span className="ml-auto text-[10px] text-slate-300 tabular-nums flex-shrink-0 opacity-0 group-hover:opacity-100">
              {id}
            </span>
          </label>,
          ...buildTree(String(o.ncode), level + 1),
        ];
      })
      .flat();
  };

  const nodes = buildTree(null, 0);

  if (offices.length === 0) {
    return (
      <p className="px-3 py-6 text-center text-[12px] text-slate-400">No branches available.</p>
    );
  }

  if (nodes.length === 0) {
    return (
      <p className="px-3 py-6 text-center text-[12px] text-slate-400">
        {onlySelected && selectedSet.size === 0
          ? 'Nothing selected yet — pick branches below, or leave empty for all branches.'
          : 'No branches match this filter.'}
      </p>
    );
  }

  return <div className="space-y-0.5">{nodes}</div>;
}
