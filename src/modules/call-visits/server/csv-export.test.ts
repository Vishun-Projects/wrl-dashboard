import { describe, expect, it } from 'vitest';
import { callPartToCsvLine } from './csv-export';
import type { SapDocPair } from '@/modules/call-visits/server/sap-doc';

const sap: SapDocPair = {
  sapDoc: '4908652310',
  sapDocPostingDate: '2026-03-10',
  sapDocDefective: null,
  sapDocDefectivePostingDate: null,
  sapDocDefectiveQty: null,
  sapDocDefectiveReceipt: null,
  sapDocDefectiveReceiptPostingDate: null,
  sapDocDefectiveReceiptQty: null,
  sapDocBarcode: null,
  sapDocBarcodeMismatch: false,
  sapDocDefectiveBarcode: null,
  sapDocDefectiveBarcodeMismatch: false,
  sapDocDefectiveReceiptBarcode: null,
  sapDocDefectiveReceiptBarcodeMismatch: false,
};

describe('call-parts csv', () => {
  it('keeps call no / barcodes / SAP docs as Excel text and dates as dd.mm.yyyy', () => {
    const line = callPartToCsvLine(
      {
        ncode: '1',
        nofficeid: '10',
        call_no: '26A1234567',
        visit_no: '3',
        visit_at: '2026-03-01',
        part_category: 'Consumable',
        part_code: '2303393',
        part_name: 'Filter',
        franchisee_code: null,
        qty: '1',
        old_barcode: null,
        new_barcode: '241223456789012345',
        remarks: null,
        call_logged_at: '2026-03-01',
        barcode: 'SN001',
        machine_name: null,
        model_code: 'M100',
        plant_name: null,
        branch_name: null,
        client_name: null,
        party_name: null,
        city: null,
        status_label: null,
        engineer_name: null,
      },
      sap
    );

    expect(line).toContain('"=""26A1234567"""');
    expect(line).toContain('"=""241223456789012345"""');
    expect(line).toContain('"=""4908652310"""');
    expect(line).toContain('"=""SN001"""');
    expect(line).toContain('"=""2303393"""');
    expect(line).toContain('01.03.2026');
    expect(line).toContain('10.03.2026');
  });
});
