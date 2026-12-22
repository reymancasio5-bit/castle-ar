import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const code = ['../apps-script/Code.gs', '../n8n/lib/sheets.js']
  .map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');

// Synthetic spreadsheets.get grid data. Only the requested REST fields are present.
function cell(value: any) {
  if (value === '' || value == null) return {};
  if (typeof value === 'object') return value;
  const key = typeof value === 'number' ? 'numberValue' : typeof value === 'boolean' ? 'boolValue' : 'stringValue';
  return { effectiveValue: { [key]: value } };
}
function formula(formulaValue: string, result: any) {
  return { ...cell(result), userEnteredValue: { formulaValue } };
}
function serial(wall: string) {
  return {
    ...cell(Date.parse(wall + 'Z') / 86400000 + 25569),
    effectiveFormat: { numberFormat: { type: wall.includes('T') ? 'DATE_TIME' : 'DATE' } },
    formattedValue: 'localized date'
  };
}
function grid(sheetId: number, title: string, rows: any[][], columnCount = 26): any {
  return {
    properties: { sheetId, title, gridProperties: { rowCount: 1000, columnCount } },
    data: [{ rowData: rows.map(row => ({ values: row.map(cell) })) }]
  };
}
function setup(sheets: any[], timeZone = 'America/Toronto') {
  const context: any = vm.createContext({});
  vm.runInContext(code, context);
  const book = context.castleBookFromSheets({ properties: { timeZone }, sheets });
  context.SpreadsheetApp = { openById: () => book, BorderStyle: { SOLID: 'SOLID' } };
  context.Utilities = {
    formatDate: context.castleSheetDateText, DigestAlgorithm: {}, Charset: {},
    computeDigest: (_: any, text: string) => Array.from(createHash('sha256').update(text).digest())
  };
  return {
    read: () => context.castleRead(),
    changes: (changes: any[]) => context.castleBuildRequests(changes, context.castleRead()),
    filters: () => context.castleFilterRequests(book)
  };
}
const headers = ['Account Manager', 'Property Name', '', 'Amount', 'Platform Payout Time',
  'Payout Bundle Amount', 'Bank Details', 'Bank Received Time', 'Bank Received Amount',
  'Verify By System', 'Verify By Daisy'];
const legacy = headers.filter(name => name !== 'Bank Details');
const withLandlord = [...headers.slice(0, 4), 'Pay To Landlord', ...headers.slice(4)];

test('n8n reads column E payouts and displaced dates without shifting the companion tab', () => {
  const regular = grid(0, 'November 2026', [
    withLandlord, ['Team A', 'Elm', 'Owner Payable', 100, -90.78],
    ['', '', 'Airbnb Payment', 25, '', serial('2026-11-01'), 72, 'Checking 5864',
      serial('2026-11-02'), 25, true, false],
    ['', '', 'AR', formula('=D2-D3', 75)],
    withLandlord, ['Team B', 'Maple', 'Total Payment', 35, 12.5],
    ['', '', 'Owner Payment', 35], ['', '', 'AR', formula('=D6-D7', 0)]
  ]);
  const companion = grid(1, 'November 2026 - Bundle Matching', [
    headers, ['Team A', 'Pine', 'Bundle Matching Only'],
    ['', '', 'Vrbo Payment', 35, serial('2026-11-03'), 80, 'Savings 7524',
      serial('2026-11-04'), 35, false, true],
    ['', '', 'End Bundle Matching']
  ]);
  const {read, changes} = setup([regular, companion]);
  const state = read();
  assert.equal(state.properties['0:2'].property.payToLandlordCents, 9078);
  assert.equal(state.properties['0:2'].property.sourceArCents, 7500);
  assert.equal(state.properties['0:6'].property.payToLandlordCents, 1250);
  assert.equal(state.payments['0:7'].payment.type, 'Owner');
  assert.equal(state.properties['1:2'].property.payToLandlordCents, undefined);
  assert.deepEqual({...state.payments['0:3'].payment}, {
    id:'0:3', type:'Airbnb', amountCents:2500, payoutDate:'2026-11-01', bundleCents:7200,
    bankDetails:'Checking 5864', bankDate:'2026-11-02', bankCents:2500, verifiedBySystem:true, verifiedByDaisy:false
  });
  assert.equal(state.payments['1:3'].payment.payoutDate, '2026-11-03');
  assert.equal(state.payments['1:3'].payment.bankDetails, 'Savings 7524');
  assert.equal(state.payments['1:3'].payment.verifiedByDaisy, true);
  const requests = changes(['0:3','1:3'].map(paymentId => ({kind:'updatePayment', paymentId, fields:{payoutDate:'2026-11-05'}})));
  const dates = requests.filter((r:any) => r.updateCells?.rows[0].values[0]?.userEnteredFormat?.numberFormat?.type === 'DATE');
  assert.deepEqual(Array.from(dates,(r:any)=>r.updateCells.start.columnIndex), [5,4]);
});

test('n8n rejects mismatched landlord layouts within one monthly tab before writing', () => {
  const missingLabel = withLandlord.map(name => name === 'Pay To Landlord' ? '' : name);
  for (const badHeader of [headers, missingLabel]) {
    const mixed = grid(0, 'November 2026', [
      withLandlord, ['Team A', 'Elm', 'Total Payment', 100, 50], ['', '', 'AR', 100],
      badHeader, ['Team A', 'Pine', 'Total Payment', 60], ['', '', 'AR', 60]
    ]);
    assert.throws(setup([mixed]).read, /layout|landlord|header/i);
  }
});

test('n8n reads both monthly layouts, companion tabs and sparse physical row coordinates', () => {
  const monthly = grid(0, 'September 2026', [
    ['AM FILTER'], ['Team B'], headers, ['Team A', 'Elm', 'Total Payment', 100],
    ['', '', 'Airbnb Payment', 45.25, serial('2026-09-01'), 50, 'Checking 0123',
      serial('2026-09-03T23:59:00'), 50, formula('=F5=I5', true), false],
    ['', '', 'AR', formula('=D4-D5', 54.75)], [], [{ effectiveFormat: { numberFormat: { type: 'DATE' } } }]
  ]);
  monthly.data[0].rowMetadata = [{}, {}, {}, { hiddenByUser: true }];
  const old = grid(4, 'Aug, 2026', [legacy, ['Team B', 'Birch', 'Total Payment', 0]], 10);
  old.data.push({ startRow: 2, startColumn: 2, rowData: [
    { values: ['Vrbo Payment', 0, '', 0, '2026-08-01', 0, false, true].map(cell) },
    { values: ['AR', 0].map(cell) }
  ] });
  const companion = grid(5, 'September 2026 - Bundle Matching', [
    headers, ['Team A', 'Oak', 'Bundle Matching Only'], ['', '', 'End Bundle Matching']
  ]);
  const empty = grid(6, 'October 2026', []);
  delete empty.data;
  const { read } = setup([monthly, old, companion, empty, grid(8, 'Notes', [['Other data']])]);
  const current = read();
  assert.equal(current.months['0'].lastRow, 6);
  assert.equal(current.months['0'].bankOffset, 1);
  assert.equal(current.months['4'].bankOffset, 0);
  assert.equal(current.months['4'].maxColumns, 10);
  assert.equal(current.months['6'].lastRow, 0);
  assert.equal(current.months['8'], undefined);
  assert.equal(current.snapshot.months.length, 3);
  assert.equal(current.snapshot.months[1].properties[1].bundleOnly, true);
  assert.equal(current.properties['0:4'].property.sourceArCents, 5475);
  assert.equal(current.properties['0:4'].property.manager, 'Team A');
  assert.deepEqual({ ...current.payments['0:5'].payment }, {
    id: '0:5', type: 'Airbnb', amountCents: 4525, payoutDate: '2026-09-01',
    bundleCents: 5000, bankDetails: 'Checking 0123', bankDate: '2026-09-03',
    bankCents: 5000, verifiedBySystem: true, verifiedByDaisy: false
  });
  const payment = current.payments['4:3'].payment;
  assert.equal(payment.bankDate, '2026-08-01');
  assert.equal(payment.bankCents, 0);
  assert.equal(payment.verifiedBySystem, false);
  assert.equal(payment.verifiedByDaisy, true);
});

test('n8n preserves manager, owner, listing, status and receipt metadata including dates and JSON', () => {
  const { read } = setup([
    grid(0, 'October 2026', [headers, ['Team A', 'Elm', 'Total Payment', 20], ['', '', 'AR', 20]]),
    grid(1, 'Account Managers', [['id', 'name', 'email', 'notes', 'active'], ['m', 'Team A', '', '', true]], 5),
    grid(2, 'Manager Tasks', [
      ['id', 'managerId', 'title', 'description', 'dueDate', 'status', 'propertyKey', 'updatedAt'],
      ['t', 'm', 'Review', '', serial('2026-11-01'), 'open', '', serial('2026-11-01T20:30:00')]
    ]),
    grid(3, 'Property Owners', [
      ['id', 'name', 'bankName', 'email', 'notes', 'active', 'propertyNames'],
      ['o', 'Ada', 'ADA', '', '', false, '["Elm"]']
    ]),
    grid(4, 'Owner Transfers', [
      ['id', 'ownerId', 'ownerName', 'bankName', 'account', 'date', 'reference', 'source', 'amountCents', 'monthId', 'allocations'],
      ['tx', 'o', 'Ada', 'ADA', '0123', serial('2026-10-03'), 'ABC', 'bank.csv', 2000, '0', '[{"propertyName":"Elm","amountCents":1000}]']
    ], 11),
    grid(5, 'Listings', [['id', 'name', 'managerId'], ['l', 'Elm', 'm']]),
    grid(6, 'Status', [
      ['Month sheet ID', 'Month', 'Property name', 'Account manager', 'Follow-up status', 'Follow-up note',
        'Follow-up updated at', 'Follow-up attachment 1', 'Follow-up attachment 2', 'Follow-up attachment 3'],
      ['0', 'October 2026', 'Elm', 'Team A', 'resolved', 'Reviewed']
    ]),
    grid(7, 'Bank Receipts', [
      ['accountIdentity', 'currency', 'reference', 'source', 'platform', 'account', 'date', 'amountCents',
        'monthId', 'propertyName', 'bundleOnly', 'paymentIndex', 'allocatedCents', 'description', 'sheet', 'sourceRow'],
      ['12340123', 'CAD', 'XYZ', 'bank.csv', 'Vrbo', '0123', serial('2026-10-04'), 500, '0', 'Elm', false, 0, 500]
    ])
  ]);
  const snapshot = read().snapshot;
  assert.equal(snapshot.months[0].properties[0].followUp.note, 'Reviewed');
  assert.equal(snapshot.tasks[0].dueDate, '2026-11-01');
  assert.equal(snapshot.tasks[0].updatedAt, '2026-11-02T01:30:00.000Z');
  assert.equal(snapshot.owners[0].active, false);
  assert.equal(snapshot.ownerTransfers[0].allocations[0].amountCents, 1000);
  assert.equal(snapshot.ownerTransfers[0].date, '2026-10-03');
  assert.equal(snapshot.listings[0].managerId, 'm');
  assert.equal(snapshot.bankReceipts[0].date, '2026-10-04');
  assert.equal(snapshot.bankReceipts[0].allocations[0].paymentIndex, 0);
});

test('n8n preserves formulas for conflicts and validation even when their results are unchanged or empty', () => {
  const revision = (expression: string) => setup([grid(1, 'May 2026', [
    headers, ['Team A', 'Elm', 'Total Payment', 2], ['', '', 'AR', formula(expression, 2)]
  ])]).read().snapshot.revision;
  assert.notEqual(revision('=D2'), revision('=D2+0'));
  const listings = grid(2, 'Listings', [['id', 'name', 'managerId'], ['l', 'Elm', formula('=""', '')]]);
  assert.throws(setup([listings]).read, /formula cells/i);
  const error = { effectiveValue: { errorValue: { type: 'REF' } }, formattedValue: '#REF!' };
  assert.throws(setup([grid(3, 'June 2026', [headers, ['Team A', 'Elm', 'Total Payment', error]])]).read, /numeric amount/);
});

for (const shifted of [false,true]) test('n8n prepares owner payments with separate allocations and one deposit indicator across '+(shifted?'legacy and E landlord tabs':'two legacy tabs'), () => {
  const { changes } = setup([
    grid(0, 'September 2026', [headers, ['Team A', 'Elm', 'Total Payment', 10], ['', '', 'AR', 10]]),
    grid(8, 'October 2026', [shifted ? withLandlord : headers, ['Team B', 'Oak', 'Total Payment', 20], ['', '', 'AR', 20]]),
    grid(9, 'Property Owners', [
      ['id', 'name', 'bankName', 'email', 'notes', 'active', 'propertyNames'],
      ['o', 'Ada', 'ADA', '', '', true, '["Elm","Oak"]']
    ])
  ]);
  const batch = changes([{
    kind: 'importOwnerTransfer', ownerId: 'o', monthId: '0', account: '0123', accountIdentity: '1000123',
    currency: 'CAD', date: '2026-11-04', reference: 'REF2026', source: 'bank.csv', bankName: 'ADA',
    amountCents: 4500, allocations: [
      { propertyId: '0:2', monthId: '0', amountCents: 1000 },
      { propertyId: '8:2', monthId: '8', amountCents: 2000 }
    ]
  }]);
  const rows = batch.map((r: any) => r.updateCells)
    .filter((op: any) => op?.rows[0].values[2]?.userEnteredValue?.stringValue === 'Owner Payment');
  assert.equal(rows.length, 2);
  for (const { start, rows: [{ values }] } of rows) {
    const share = start.sheetId === 0 ? 10 : 20;
    const offset = shifted && start.sheetId === 8 ? 1 : 0;
    assert.equal(values[3].userEnteredValue.numberValue, share);
    if (offset) assert.equal(values[4].userEnteredValue, undefined);
    assert.equal(values[5+offset].userEnteredValue.numberValue, 45);
    assert.equal(values[8+offset].userEnteredValue.numberValue, share);
    assert.equal(values[9+offset].userEnteredValue.boolValue, true);
    const date = batch.find((r:any)=>r.updateCells?.start?.sheetId===start.sheetId &&
      r.updateCells.start.rowIndex===start.rowIndex && r.updateCells.rows[0].values[0]?.userEnteredFormat?.numberFormat?.type==='DATE');
    assert.equal(date.updateCells.start.columnIndex, 7+offset);
  }
});

test('n8n team filter only updates changed visibility runs, keeps selectors and excludes tabs without a selector area', () => {
  const rows = [
    ['AM FILTER'], ['Team A'], headers, ['Team B', 'Birch', 'Total Payment', 15], ['', '', 'AR', 15],
    [], headers, ['Team A', 'Elm', 'Total Payment', 20], ['', '', 'AR', 20]
  ];
  const data = grid(0, 'September 2026', rows);
  const noSelector = grid(1, 'October 2026', rows.slice(2));
  const other = grid(2, 'Notes', rows);
  const filter = () => setup([data, noSelector, other]).filters();
  const updates = () => filter().filter((r: any) => r.updateDimensionProperties);
  const first = updates();
  assert.equal(first.length, 1);
  assert.deepEqual({ ...first[0].updateDimensionProperties.range }, { sheetId: 0, dimension: 'ROWS', startIndex: 2, endIndex: 5 });
  assert.equal(first[0].updateDimensionProperties.properties.hiddenByUser, true);
  assert.equal(filter().filter((r: any) => r.updateBorders).length, 2);
  data.data[0].rowMetadata = [{}, {}, ...Array(3).fill({ hiddenByUser: true })];
  assert.equal(filter().length, 0);
  data.data[0].rowData[1].values[0] = cell('All');
  assert.equal(updates()[0].updateDimensionProperties.properties.hiddenByUser, false);
  data.data[0].rowMetadata = [{}, {}, { hiddenByFilter: true }];
  data.basicFilter = { range: { sheetId: 0 } };
  assert.equal(filter()[0].clearBasicFilter.sheetId, 0);
});
