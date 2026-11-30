import { describe, expect, it } from 'vitest';
import { collectDescendantIds, idsForSelectAllMatching } from './branch-tree-helpers';

const offices = [
  { ncode: 1, vcompanyname: 'India', nunder: 0 },
  { ncode: 10, vcompanyname: 'Mumbai HO', nunder: 1 },
  { ncode: 11, vcompanyname: 'Mumbai West', nunder: 10 },
  { ncode: 20, vcompanyname: 'Delhi HO', nunder: 1 },
  { ncode: 21, vcompanyname: 'Delhi North', nunder: 20 },
];

describe('branch-tree-helpers', () => {
  it('collects descendants including self', () => {
    expect(collectDescendantIds(offices, '10')).toEqual(['10', '11']);
    expect(collectDescendantIds(offices, '1').sort()).toEqual(['1', '10', '11', '20', '21']);
  });

  it('select-all matching expands to descendants, not ancestors', () => {
    expect(idsForSelectAllMatching(offices, '').sort()).toEqual(['1', '10', '11', '20', '21']);
    expect(idsForSelectAllMatching(offices, 'Mumbai').sort()).toEqual(['10', '11']);
    expect(idsForSelectAllMatching(offices, 'Delhi North')).toEqual(['21']);
  });
});
