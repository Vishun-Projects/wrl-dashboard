export type BranchOffice = {
  ncode: number | string;
  vcompanyname: string;
  nunder?: number | string;
};

export function collectDescendantIds(offices: BranchOffice[], id: string): string[] {
  const children = offices.filter((c) => String(c.nunder) === String(id));
  let ids = [id];
  for (const c of children) {
    ids = [...ids, ...collectDescendantIds(offices, String(c.ncode))];
  }
  return ids;
}

/** Direct search matches plus their descendants — used by "Select all" while filtering. */
export function idsForSelectAllMatching(offices: BranchOffice[], search: string): string[] {
  const q = search.trim().toLowerCase();
  if (!q) return offices.map((o) => String(o.ncode));
  const ids = new Set<string>();
  for (const o of offices) {
    const name = o.vcompanyname.toLowerCase();
    const code = String(o.ncode);
    if (name.includes(q) || code.includes(search.trim())) {
      for (const id of collectDescendantIds(offices, code)) ids.add(id);
    }
  }
  return [...ids];
}

export function buildVisibleBranchIds(
  offices: BranchOffice[],
  search: string
): Set<string> | null {
  if (!search) return null;
  const ids = new Set<string>();
  const searchLower = search.toLowerCase();

  const directMatches = offices.filter(
    (o) => o.vcompanyname.toLowerCase().includes(searchLower) || String(o.ncode).includes(search)
  );

  const officeMap = new Map<string, BranchOffice>();
  const childrenMap = new Map<string, string[]>();
  offices.forEach((o) => {
    const id = String(o.ncode);
    officeMap.set(id, o);
    const parentId = String(o.nunder || '0');
    if (!childrenMap.has(parentId)) childrenMap.set(parentId, []);
    childrenMap.get(parentId)!.push(id);
  });

  const addAncestors = (id: string) => {
    const office = officeMap.get(id);
    if (office && office.nunder && String(office.nunder) !== '0') {
      const parentId = String(office.nunder);
      if (!ids.has(parentId)) {
        ids.add(parentId);
        addAncestors(parentId);
      }
    }
  };

  const addDescendants = (id: string) => {
    const children = childrenMap.get(id) || [];
    children.forEach((childId) => {
      if (!ids.has(childId)) {
        ids.add(childId);
        addDescendants(childId);
      }
    });
  };

  directMatches.forEach((o) => {
    const id = String(o.ncode);
    ids.add(id);
    addAncestors(id);
    addDescendants(id);
  });

  return ids;
}
