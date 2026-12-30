import test from 'node:test';
import assert from 'node:assert/strict';
import {matchAmounts,prepareMatchedAmounts,suggestAmountColumns,downloadAmountTemplate,type MatchInput} from '../src/amount-matching.ts';
import {ImportReviewRequired} from '../src/import-save.ts';
import {readSpreadsheet} from '../src/excel.ts';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
import type {Month,Payment,Snapshot} from '../src/types.ts';
import type {ImportDestination} from '../src/import.ts';

const owner: Payment = {id:'payment',type:'Owner',amountCents:900,bankCents:null,bankDate:'',payoutDate:'',bundleCents:null,verifiedByDaisy:false};
const month: Month = {id:'test',label:'October 2026',month:'2026-10',properties:[
  {id:'1',name:'Apple House',manager:'Team 1',totalCents:2000,payments:[owner]},
  {id:'2',name:'Berry House',manager:'Team 2',totalCents:5000,payments:[]},
  {id:'bundle',name:'Apple House',manager:'Team 1',bundleOnly:true,totalCents:0,payments:[]},
]};
const snapshot = (latest:Month):Snapshot => ({revision:'new',months:[latest],updatedAt:'',spreadsheetUrl:''});
const input = (rows:unknown[][],destination:ImportDestination='total'):MatchInput => ({
  fileName:'amounts.csv',sheet:{name:'Amounts',rows:rows.map(row=>row.map(value=>({value})))},
  options:{nameColumn:0,amountColumn:1,headerRow:null,sumDuplicates:false,destination},choices:{},
});

test('generic and ambiguous headers require a field or column choice',()=>{
  assert.deepEqual(suggestAmountColumns(input([['Property Name','Amount']]).sheet,0),{nameColumn:0,amountColumn:1,field:''});
  assert.deepEqual(suggestAmountColumns(input([['Owner Payable','Unit']]).sheet,0),{nameColumn:1,amountColumn:0,field:'total'});
  assert.deepEqual(suggestAmountColumns(input([['Listing','Amount','Owner Payment']]).sheet,0),{nameColumn:0,amountColumn:-1,field:''});
});
test('a local workbook template preserves numeric-looking property names and leaves fees blank',async()=>{
  const xlsx=runInThisContext(readFileSync('public/vendor/xlsx.full.min.js','utf8')+'\nXLSX;');
  const oldWindow=globalThis.window;
  let file:File | undefined;
  try {
    globalThis.window={XLSX:{...xlsx,writeFile:(book:unknown,name:string)=>{
      file=new File([xlsx.write(book,{type:'array',bookType:'xlsx'})],name);
    }}} as Window & typeof globalThis;
    const target=structuredClone(month);
    target.properties[0].name='001';
    downloadAmountTemplate(target);
    assert.ok(file);
    const [sheet]=await readSpreadsheet(file);
    assert.deepEqual(sheet.rows.map(row=>row[0].value),['Property Name','001','Berry House']);
    assert.equal(sheet.rows[1][1].value,'');
    const data=input([]);
    data.sheet=sheet;
    data.options.headerRow=0;
    assert.equal(matchAmounts(target,data).changes.length,0);
    assert.throws(()=>matchAmounts({...target,month:'2026-11'},data),/different reporting month/i);
  } finally {
    globalThis.window=oldWindow;
  }
});
test('empty legacy slots are not counted as multiple active payments',()=>{
  const target=structuredClone(month);
  target.properties[0].payments=['blank','filled','blank2'].map(id=>({...owner,type:'Airbnb',id,amountCents:id==='filled'?500:null}));
  const data=input([['Apple House',12]],'Airbnb1');
  assert.deepEqual(matchAmounts(target,data).changes,[{kind:'updatePayment',paymentId:'filled',fields:{amountCents:1200}}]);
});
test('name matching excludes bundles, preserves source names, and never assigns unknown rows automatically',()=>{
  const data=input([[' apple  HOUSE ',0],['Bery House',26],['Bad',22],['Grand Total',48],['Apple House','']]);
  const before=structuredClone(month);
  const preview=matchAmounts(month,data);
  assert.equal(preview.unmatchedCount,2);
  assert.equal(preview.skippedCount,2);
  assert.deepEqual(preview.changes,[{kind:'setTotal',propertyId:'1',amountCents:0}]);
  data.choices={2:'Berry House',3:null};
  const resolved=matchAmounts(month,data);
  assert.equal(resolved.unmatchedCount,0);
  assert.equal(resolved.skippedCount,3);
  assert.equal(resolved.rows[1].name,'Bery House');
  assert.equal(resolved.rows[1].propertyName,'Berry House');
  assert.equal(resolved.rows[2].originalAmount,'22');
  assert.equal(resolved.changes.length,2);
  assert.deepEqual(month,before);
});
test('payments replace once, append only where missing, and exclude unchanged values',()=>{
  const data=input([['Apple House',10],['Berry House',22]],'Owner');
  const preview=matchAmounts(month,data);
  assert.deepEqual(preview.changes,[
    {kind:'updatePayment',paymentId:'payment',fields:{amountCents:1000}},
    {kind:'appendPayments',propertyId:'2',payments:[{type:'Owner',amountCents:2200}]},
  ]);
  assert.deepEqual(prepareMatchedAmounts(month,data,preview.changes,snapshot(month)),preview.changes);
  assert.equal(matchAmounts(month,input([['Apple House',9]],'Owner')).changes.length,0);
});
test('duplicates require explicit summing and malformed values block the whole group',()=>{
  const data=input([['Apple House',1],['Different',12]]);
  data.choices={2:'Apple House'};
  assert.equal(matchAmounts(month,data).invalidCount,2);
  data.options.sumDuplicates=true;
  assert.deepEqual(matchAmounts(month,data).changes,[{kind:'setTotal',propertyId:'1',amountCents:1300}]);
  data.sheet.rows[1][1].value='bad';
  assert.equal(matchAmounts(month,data).changes.length,0);
});
test('payment rows with bank evidence, prior verification, or multiple existing payments require review',()=>{
  const data=input([['Apple House',1]],'Owner');
  const current=structuredClone(month);
  for(const payments of [[{...owner,bankCents:900}],[{...owner,verifiedByDaisy:true}],[owner,{...owner,id:'second'}]]){
    current.properties[0].payments=payments;
    const result=matchAmounts(current,data);
    assert.equal(result.invalidCount,1);
    assert.equal(result.changes.length,0);
  }
});
test('fresh matching follows row moves and stops on concurrent edits, removals or newly protected payments',()=>{
  const data=input([['Apple House',19]]);
  const current=structuredClone(month);
  current.properties[0].id='moved';
  const approved=matchAmounts(month,data).changes;
  assert.deepEqual(prepareMatchedAmounts(month,data,approved,snapshot(current)),[{kind:'setTotal',propertyId:'moved',amountCents:1900}]);
  current.properties[0].totalCents=2100;
  assert.throws(()=>prepareMatchedAmounts(month,data,approved,snapshot(current)),ImportReviewRequired);
  const paymentData=input([['Apple House',25]],'Owner');
  const paymentChanges=matchAmounts(month,paymentData).changes;
  current.properties[0].payments[0].bankDate='2026-10-23';
  assert.throws(()=>prepareMatchedAmounts(month,paymentData,paymentChanges,snapshot(current)),ImportReviewRequired);
  current.properties.shift();
  assert.throws(()=>prepareMatchedAmounts(month,data,approved,snapshot(current)),ImportReviewRequired);
});
