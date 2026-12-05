import { describe, expect, it } from 'vitest';
import { MIS_CLIENT_RAW_KEEP_KEYS, slimImportRaw } from './slim-raw';

describe('slimImportRaw', () => {
  it('keeps report columns and drops the rest', () => {
    const slim = slimImportRaw({
      'Call Log Date': '01/12/2026',
      VDate: '02/12/2026',
      'Customer Name': 'Acme',
      State: 'MH',
      'Noise Column': 'drop me',
      Extra: 'also drop',
      '': 'empty key ignored via allowlist',
    });
    expect(slim).toEqual({
      'Call Log Date': '01/12/2026',
      VDate: '02/12/2026',
      'Customer Name': 'Acme',
      State: 'MH',
    });
    expect(slim['Noise Column']).toBeUndefined();
  });

  it('omits blank values', () => {
    expect(slimImportRaw({ State: '', Town: 'Pune' })).toEqual({ Town: 'Pune' });
  });

  it('allowlist covers aggregate raw keys', () => {
    for (const key of [
      'Call Log Date',
      'VDate',
      'State',
      'Entity Name',
      'Customer Name',
      'CustomerName',
      'Customer',
      'Town',
      'Branchname',
    ]) {
      expect(MIS_CLIENT_RAW_KEEP_KEYS).toContain(key);
    }
  });
});
