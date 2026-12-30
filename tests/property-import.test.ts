import test from 'node:test';
import assert from 'node:assert/strict';
import * as importer from '../src/property-import.ts';
import type { Month } from '../src/types.ts';
import type { ImportSheet } from '../src/import.ts';
import { inferColumns } from '../src/import.ts';
import {balance,collected} from '../src/domain.ts';
import {createPreviewApi} from '../src/preview-api.ts';

const month: Month = { id: 'm', label: 'September 2026', month: '2026-09', properties: [{ id: 'p', name: 'Jarvis', manager: 'Team B', totalCents: 37048, payments: [0, 1, 2].map(i => ({ id: `a${i}`, type: 'Airbnb', amountCents: null, payoutDate: '', bundleCents: null, bankDate: '', bankCents: null, verifiedByDaisy: false })) }] };
const sheet = (rows: unknown[][]): ImportSheet => ({ name: 'CSV', rows: rows.map(row => row.map(value => ({ value }))) });
const data = sheet([['Date', 'Arriving by date', 'Type', 'Listing', 'Currency', 'Amount', 'Paid out'], ['10/02/2026', '10/09/2026', 'Payout', '', 'CAD', '', '381.40'], ['10/02/2026', '', 'Co-Host payout', 'Airbnb listing title', 'CAD', '116.86', '']]);
const options = { headerRow: 0, nameColumn: 3, amountColumn: 5, destination: 'Airbnb1' as const, sumDuplicates: false, propertyName: 'Jarvis', manager: '', total: '370.48', airbnbSlot: 'auto' as const };

test('Listings shortcut targets an existing zero-amount AR record for Airbnb imports',()=>{
 const zero=structuredClone(month);zero.properties[0].totalCents=0;
 const result=importer.buildPropertyImportPreview(zero,data,{...options,total:'0',targetAr:true});
 assert.equal(result.newProperty,false);
 assert.ok(result.changes.some(c=>c.kind==='updatePayment'&&c.paymentId==='a0'));
 assert.ok(!result.changes.some(c=>c.kind==='addProperty'));
});

test('owner-received Airbnb payout is retained but does not reduce the management fee balance',async()=>{
 const api=createPreviewApi(true),before=await api.read(),m=before.months[0];
 const source=structuredClone(data);source.rows[2][5].value='291.04';
 const result=importer.buildPropertyImportPreview(m,source,{...options,propertyName:m.properties[0].name,total:'23.11',airbnbRecipient:'owner'});
 const saved=await api.save(before.revision,result.changes),p=saved.months[0].properties[0];
 assert.equal(p.payments[0].amountCents,29104);assert.equal(p.payments[0].receivedBy,'owner');
 assert.equal(collected(p),0);assert.equal(balance(p),2311);
 await assert.rejects(api.save(saved.revision,[{kind:'updatePayment',paymentId:p.payments[0].id,fields:{type:'Owner'}}]),/Only Airbnb/);
 assert.equal(importer.buildPropertyImportPreview(saved.months[0],source,{...options,propertyName:p.name,total:'23.11',airbnbRecipient:'owner'}).changes.length,0);
});

test('Airbnb listing cells and the Listing column are optional', () => {
 const expected=importer.buildPropertyImportPreview(month,data,options).changes;
 const blank=structuredClone(data); blank.rows[2][3].value='';
 assert.deepEqual(importer.buildPropertyImportPreview(month,blank,options).changes,expected);
 const absent=structuredClone(data); absent.rows.forEach(row=>row.splice(3,1));
 assert.equal(importer.isAirbnbSheet(absent,0),true);
 assert.deepEqual(importer.buildPropertyImportPreview(month,absent,options).changes,expected);
 absent.rows.unshift([{value:'Payout export'}]);
 assert.equal(inferColumns(absent).headerRow,1);
});

test('maps Airbnb detail amount and payout header to selected database property, keeping manual total', () => {
  const result = importer.buildPropertyImportPreview(month, data, options);
  assert.deepEqual(result.changes, [{ kind: 'updatePayment', paymentId: 'a0', fields: { amountCents: 11686, payoutDate: '2026-10-09', bundleCents: 38140 } }]);
  assert.equal(result.rows.find(row => row.status === 'ready')?.propertyName, 'Jarvis');
  const changedTotal = importer.buildPropertyImportPreview(month, data, { ...options, total: '400' });
  assert.ok(changedTotal.changes.some(c => c.kind === 'setTotal' && c.amountCents === 40000));
});

test('import errors identify the manual amount as Owner Payable', () => {
  assert.throws(() => importer.buildPropertyImportPreview(month, data, {...options, total:'-1'}), /Owner Payable/);
  const manual = sheet([['Property','Amount'],['Jarvis',100]]);
  assert.throws(() => importer.buildPropertyImportPreview(month, manual, {...options, destination:'total'}), /Owner Payable/);
});

test('creates a new property with manual total and initial payment in one mutation', () => {
  const result = importer.buildPropertyImportPreview(month, data, { ...options, propertyName: 'New house', manager: 'Team C' });
  assert.deepEqual(result.changes, [{ kind: 'addProperty', monthId: 'm', name: 'New house', manager: 'Team C', totalCents: 37048, initialPayments: [{ index: 0, amountCents: 11686, payoutDate: '2026-10-09', bundleCents: 38140 }] }]);
  assert.throws(() => importer.buildPropertyImportPreview(month, data, { ...options, propertyName: 'New house' }), /manager/i);
  assert.equal((importer.buildPropertyImportPreview(month, data, { ...options, manager:'Team B', total: '' }).changes[0] as any).bundleOnly, true);
});

test('successive imports fill separate slots and repeat imports do not double count', () => {
  const updated = structuredClone(month);
  Object.assign(updated.properties[0].payments[0], { amountCents: 11686, payoutDate: '2026-10-09', bundleCents: 38140 });
  assert.equal(importer.buildPropertyImportPreview(updated, data, options).changes.length, 0);
  const second = structuredClone(data);
  second.rows[1][1].value = '10/13/2026'; second.rows[1][6].value = '602.17'; second.rows[2][5].value = '130.81';
  assert.deepEqual(importer.buildPropertyImportPreview(updated, second, options).changes, [{ kind: 'updatePayment', paymentId: 'a1', fields: { amountCents: 13081, payoutDate: '2026-10-13', bundleCents: 60217 } }]);
});

test('invalid dates, missing payout headers and multiple listings block Airbnb import', () => {
  const badDate = structuredClone(data); badDate.rows[1][1].value = '02/30/2026';
  assert.throws(() => importer.buildPropertyImportPreview(month, badDate, options), /date/i);
  const orphan = structuredClone(data); orphan.rows.splice(1, 1);
  assert.throws(() => importer.buildPropertyImportPreview(month, orphan, options), /payout/i);
  const mixed = structuredClone(data); mixed.rows.push(structuredClone(mixed.rows[2])); mixed.rows[3][3].value = 'Another listing';
  assert.throws(() => importer.buildPropertyImportPreview(month, mixed, options), /listing/i);
});

test('full slots append automatically while explicit replacement is available', () => {
  const full = structuredClone(month); full.properties[0].payments.forEach(p => { p.amountCents = 100; });
  assert.equal(importer.buildPropertyImportPreview(full, data, options).changes[0].kind, 'appendPayments');
  assert.equal(importer.buildPropertyImportPreview(full, data, { ...options, airbnbSlot: '1' }).changes[0].kind, 'updatePayment');
});

test('incomplete Airbnb headers cannot silently downgrade to a plain amount import', () => {
  for (const missing of [['Arriving by date','Date'],['Amount'],['Currency'],['Type'],['Paid out']]) {
    const malformed = structuredClone(data);
    for(const cell of malformed.rows[0]) if(missing.includes(String(cell.value))) cell.value = '';
    assert.throws(() => importer.buildPropertyImportPreview(month, malformed, options), /header/i);
  }
});

test('reordered Date-only exports find the real Amount after a title, even without Listing', () => {
  const reordered=sheet([['Payout history'],['Paid  out',' AMOUNT ','Service fee','Currency','Type','Date'],
    ['750.89','',0,'CAD','Payout','11/23/2026'],['','48.95',3,'CAD','Co-host payout','11/22/2026']]);
  const mapping=inferColumns(reordered);
  assert.equal(mapping.headerRow,1);
  assert.equal(mapping.amountColumn,1);
  assert.equal(importer.isAirbnbSheet(reordered,1),true);
  const result=importer.buildPropertyImportPreview(month,reordered,{...options,...mapping});
  assert.deepEqual(result.changes,[{kind:'updatePayment',paymentId:'a0',fields:{amountCents:4895,payoutDate:'2026-11-23',bundleCents:75089}}]);
});

test('an ambiguous Amount column is rejected before a payment can be saved', () => {
  const duplicate=structuredClone(data);
  duplicate.rows[0].push({value:' Amount '});
  duplicate.rows[2].push({value:'999'});
  assert.throws(()=>importer.buildPropertyImportPreview(month,duplicate,options),/duplicate.*amount/i);
});

test('plain spreadsheets exclude total rows when summing into a selected property', () => {
  const plain = sheet([['Property', 'Amount'], ['Source listing', 12], ['Total', 12]]);
  const result = importer.buildPropertyImportPreview(month, plain, { ...options, nameColumn: 0, amountColumn: 1, sumDuplicates: true });
  assert.deepEqual(result.changes, [{ kind: 'updatePayment', paymentId: 'a0', fields: { amountCents: 1200 } }]);
});

test('single-property files with no recognized property column still skip labeled summary rows',()=>{
  const plain=sheet([['Description','Amount'],['First payment',12],['Total',12]]);
  const result=importer.buildPropertyImportPreview(month,plain,{...options,nameColumn:-1,amountColumn:1,sumDuplicates:true});
  assert.deepEqual(result.changes,[{kind:'updatePayment',paymentId:'a0',fields:{amountCents:1200}}]);
  assert.equal(result.skippedCount,1);
});

test('single-property review preserves source names and refuses to sum different properties',()=>{
  const config={...options,nameColumn:0,amountColumn:1,sumDuplicates:true};
  const rows=sheet([['Property Name','Amount'],['North Listing',12],['NORTH  LISTING',10],['Unused','']]);
  const review=importer.buildPropertyImportPreview(month,rows,config);
  assert.deepEqual(review.rows.slice(0,2).map(row=>[row.name,row.propertyName]),[['North Listing','Jarvis'],['NORTH  LISTING','Jarvis']]);
  assert.equal(review.changes.length,1);
  rows.rows[2][0].value='Other Listing';
  for (const nameColumn of [0,-1,1]) {
    assert.throws(()=>importer.buildPropertyImportPreview(month,rows,{...config,nameColumn}),/multiple properties.*match by property/i);
  }
});
test('single-property imports respect protected rows and never choose the first of several Owner or Vrbo payments',()=>{
  const plain=sheet([['Property Name','Amount'],['Jarvis',11]]);
  for(const type of ['Owner','Vrbo','Airbnb'] as const){
    const config={...options,nameColumn:0,amountColumn:1,destination:type==='Airbnb'?'Airbnb1' as const:type};
    const current=structuredClone(month);
    const payment={...current.properties[0].payments[0],type,amountCents:1000};
    for(const evidence of [{bankDate:'2026-10-01'},{bankDetails:'Checking 1000'},{bankCents:0},{verifiedByDaisy:true},{verifiedBySystem:true},{receivedBy:'owner' as const},{payoutDate:'2026-10-02'},{bundleCents:500}]){
      current.properties[0].payments=[{...payment,...evidence}];
      assert.throws(()=>importer.buildPropertyImportPreview(current,plain,config),/verification details/i);
      const same=sheet([['Property Name','Amount'],['Jarvis',10]]);
      assert.deepEqual(importer.buildPropertyImportPreview(current,same,config).changes,[]);
    }
    if(type==='Airbnb')continue;
    current.properties[0].payments=[payment,{...payment,id:'another'}];
    assert.throws(()=>importer.buildPropertyImportPreview(current,plain,config),/multiple .* payments/i);
    current.properties[0].payments[0].amountCents=null;
    assert.deepEqual(importer.buildPropertyImportPreview(current,plain,config).changes,[{kind:'updatePayment',paymentId:'another',fields:{amountCents:1100}}]);
  }
});

test('explicit Airbnb replacements protect bank evidence and verification',()=>{
  for(const evidence of [{bankDate:'2026-10-01'},{bankDetails:'Checking 1000'},{bankCents:0},{verifiedByDaisy:true},{verifiedBySystem:true},{receivedBy:'owner' as const}]){
    const current=structuredClone(month);
    Object.assign(current.properties[0].payments[0],{amountCents:1000},evidence);
    assert.throws(()=>importer.buildPropertyImportPreview(current,data,{...options,airbnbSlot:'1'}),/verification details/i);
  }
});

test('manual imports append only the selected platform row when its slot is missing', () => {
 const compact=structuredClone(month);
 compact.properties[0].payments=[{id:'owner',type:'Owner',amountCents:0,payoutDate:'',bundleCents:null,bankDate:'',bankCents:null,verifiedByDaisy:false}];
 const plain=sheet([['Property','Amount'],['Source listing',12]]);
 for(const destination of ['Airbnb1','Airbnb3','Vrbo'] as const) {
  const result=importer.buildPropertyImportPreview(compact,plain,{...options,nameColumn:0,amountColumn:1,destination});
  assert.equal(result.invalidCount,0);
  assert.deepEqual(result.changes,[{kind:'appendPayments',propertyId:'p',payments:[{amountCents:1200,type:destination==='Vrbo'?'Vrbo':'Airbnb'}]}]);
 }
});

test('one invalid detail prevents a partial payout sum', () => {
  const bad = structuredClone(data); bad.rows.push(structuredClone(bad.rows[2])); bad.rows[3][5].value = 'invalid';
  assert.throws(() => importer.buildPropertyImportPreview(month, bad, options), /amount/i);
});

test('a single payout sums detail amounts while retaining the bundle once', () => {
  const grouped = structuredClone(data); grouped.rows.push(structuredClone(grouped.rows[2])); grouped.rows[3][5].value = '-6.86';
  assert.deepEqual(importer.buildPropertyImportPreview(month, grouped, options).changes, [{ kind: 'updatePayment', paymentId: 'a0', fields: { amountCents: 11000, payoutDate: '2026-10-09', bundleCents: 38140 } }]);
});

test('explicit replacement advances past an unchanged payout before writing the next payout', () => {
  const existing = structuredClone(month);
  Object.assign(existing.properties[0].payments[0], { amountCents: 11686, payoutDate: '2026-10-09', bundleCents: 38140 });
  const multiple = structuredClone(data);
  const next = structuredClone(data.rows.slice(1));
  next[0][1].value = '10/13/2026'; next[0][6].value = '602.17'; next[1][5].value = '130.81';
  multiple.rows.push(...next);
  const result = importer.buildPropertyImportPreview(existing, multiple, {...options, airbnbSlot: '1'});
  assert.deepEqual(result.changes, [{kind:'updatePayment', paymentId:'a1', fields:{amountCents:13081,payoutDate:'2026-10-13',bundleCents:60217}}]);
  assert.equal(result.rows[1].status, 'skipped');
  assert.equal(result.rows[3].slot, 2);
});

test('Airbnb imports bank details and enriches existing payments without duplicating them',()=>{
 const bankData=structuredClone(data);bankData.rows[0].push({value:'Details'});bankData.rows[1].push({value:'Transfer to Xin Hong, Checking 5864 (CAD)'});
 const preview=importer.buildPropertyImportPreview(month,bankData,options);
 const change=preview.changes.find(c=>c.kind==='updatePayment');assert.equal(change?.kind,'updatePayment');if(change?.kind!=='updatePayment')return;
 assert.equal(change.fields.bankDetails,'Checking 5864 (CAD)');
 const existing=structuredClone(month);Object.assign(existing.properties[0].payments[0],change.fields);delete existing.properties[0].payments[0].bankDetails;
 const backfill=importer.buildPropertyImportPreview(existing,bankData,options);assert.equal(backfill.changes.length,1);assert.equal(backfill.changes[0].kind,'updatePayment');
 Object.assign(existing.properties[0].payments[0],change.fields);assert.equal(importer.buildPropertyImportPreview(existing,bankData,options).changes.length,0);
 bankData.rows[1][7].value='Transfer to Someone, Checking 9999 (CAD)';assert.equal(importer.buildPropertyImportPreview(existing,bankData,options).changes.length,1);
});

test('payout currency survives an import and a suffix-only historical record reimports without appending or clearing verification',()=>{
 const bankData=structuredClone(data);bankData.rows[0].push({value:'Details'});bankData.rows[1].push({value:'Transfer to Example, Checking 0123 (CAD)'});
 const change=importer.buildPropertyImportPreview(month,bankData,options).changes.find(c=>c.kind==='updatePayment')!;
 assert.equal(change.fields.bankDetails,'Checking 0123 (CAD)');
 const prior=structuredClone(month);Object.assign(prior.properties[0].payments[0],change.fields,{bankDetails:'Checking 0123',verifiedBySystem:true});
 assert.equal(importer.buildPropertyImportPreview(prior,bankData,options).changes.length,0);
 bankData.rows[1].at(-1)!.value='Transfer to Example, Checking 0123 (USD)';
 assert.throws(()=>importer.buildPropertyImportPreview(month,bankData,options),/currenc/i);
});
