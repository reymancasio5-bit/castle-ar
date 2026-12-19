import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createExportSheets, exportWorkbook } from '../src/excel.ts';
import type { Payment, Snapshot } from '../src/types.ts';

function receipt(id: string, amountCents: number): Payment {
  return {
    id, amountCents, type: 'Owner', payoutDate: '', bundleCents: 50000,
    bankDate: '2026-06-03', bankCents: amountCents, verifiedByDaisy: false,
  };
}

const snapshot: Snapshot = {
  revision: 'test', updatedAt: '', spreadsheetUrl: '',
  months: [{
    id: 'm', month: '2026-05', label: 'May 2026',
    properties: [
      { id: 'a', name: 'North', manager: 'A', totalCents: 10000,
        payments: [receipt('p1', 8000), receipt('p2', 5501)] },
      { id: 'b', name: 'South', manager: 'A', totalCents: 5000, payToLandlordCents: 600,
        payments: [receipt('p3', 4000), { ...receipt('p4', 9999), type: 'Airbnb', receivedBy: 'owner' }] },
      { id: 'c', name: 'East', manager: 'B', totalCents: 0, payments: [receipt('p5', 201)] },
      { id: 'd', name: 'West', manager: 'B', totalCents: 101, payments: [] },
      { id: 'e', name: 'Bundle only', manager: 'A', totalCents: 0, bundleOnly: true,
        payments: [{ ...receipt('p6', 50000), type: 'Airbnb' }] },
    ],
  }],
};

test('monthly export keeps credits separate from other properties’ outstanding amounts', () => {
  const { summary, records, bundleRecords } = createExportSheets(snapshot, 'm');
  const totals = Object.fromEntries(summary);
  assert.equal(totals['Total expected'], 151.01);
  assert.equal(totals['Payments recorded'], 177.02);
  assert.equal(totals['Accounts receivable'], 11.01);
  assert.equal(totals.Overpaid, 37.02);
  assert.equal(records[0]['Accounts receivable'], 0);
  assert.equal(records[0].Overpaid, 35.01);
  assert.equal(records[1].Overpaid, undefined);
  assert.equal(records[2]['Accounts receivable'], 10);
  assert.equal(records[2]['Pay To Landlord'], 6);
  assert.equal(records[2].Overpaid, 0);
  assert.equal(records[4].Overpaid, 2.01);
  assert.equal(records[5]['Accounts receivable'], 1.01);
  assert.ok(!('Overpaid' in bundleRecords[0]));
});

test('the workbook records a split Airbnb return once, including when the landlord amount is already entered',()=>{
  const month=snapshot.months[0];
  for (const payToLandlordCents of [undefined,409,700]) {
    const property = {
      ...month.properties[0], name:'Cedar Court', totalCents:6603, payToLandlordCents,
      payments:[{...receipt('a',4012),type:'Airbnb' as const},{...receipt('b',3000),type:'Airbnb' as const}]
    };
    const {records,summary}=createExportSheets({...snapshot,months:[{...month,properties:[property]}]},month.id);
    assert.deepEqual(records.map(row=>row['Payment amount']),[40.12,30]);
    assert.deepEqual(records.map(row=>row['Bank amount']),[40.12,30]);
    assert.deepEqual(records.map(row=>row['Pay To Landlord']),[payToLandlordCents===700?7:4.09,undefined]);
    assert.deepEqual(records.map(row=>row['Airbnb Returned To Landlord']),[4.09,undefined]);
    assert.deepEqual(records.map(row=>row.Overpaid),[0,undefined]);
    const totals=Object.fromEntries(summary);
    assert.equal(totals['Payments recorded'],70.12);
    assert.equal(totals['Airbnb returned to landlords'],4.09);
    assert.equal(totals['Kept after Airbnb returns'],66.03);
    assert.equal(totals['Accounts receivable'],0);
    assert.equal(totals.Overpaid,0);
  }
});

test('downloaded workbook contains numeric overpayments once per property and keeps gross payments', () => {
  const xlsx = runInNewContext(readFileSync('public/vendor/xlsx.full.min.js', 'utf8') + '\nXLSX;');
  let book: any;
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    XLSX: { ...xlsx, writeFile: (data: unknown) => {
      book = xlsx.read(xlsx.write(data, { type: 'array', bookType: 'xlsx' }), { type: 'array', cellNF: true });
    } },
  } });
  try {
    exportWorkbook(snapshot, 'm');
    const { Summary, Payments } = book.Sheets;
    assert.equal(Summary.B5.v, 11.01);
    assert.equal(Summary.A6.v, 'Overpaid');
    assert.equal(Summary.B6.v, 37.02);
    assert.equal(Summary.B6.z, Summary.B5.z);
    const rows = xlsx.utils.sheet_to_json(Payments);
    assert.equal(rows[0]['Payment amount'], 80);
    assert.equal(rows[1]['Payment amount'], 55.01);
    assert.equal(rows[1]['Bundled payment'], 500);
    assert.equal(rows.reduce((sum: number, r: { Overpaid?: number }) => sum + Math.round((r.Overpaid ?? 0) * 100), 0), 3702);
    const month=snapshot.months[0];
    const property={...month.properties[0],totalCents:6603,payments:[
      {...receipt('cedar',7012),type:'Airbnb' as const}
    ]};
    exportWorkbook({...snapshot,months:[{...month,properties:[property]}]},'m');
    const [returned]=xlsx.utils.sheet_to_json(book.Sheets.Payments);
    assert.equal(returned['Pay To Landlord'],4.09);
    assert.equal(returned['Airbnb Returned To Landlord'],4.09);
    assert.equal(returned.Overpaid,0);
    assert.equal(book.Sheets.Summary.B7.v,4.09);
    assert.equal(book.Sheets.Summary.B8.v,66.03);
    assert.equal(book.Sheets.Summary.B8.z,Summary.B5.z);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
