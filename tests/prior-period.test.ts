import test from 'node:test';
import assert from 'node:assert/strict';
import * as owners from '../src/owners.ts';
import {propertyStatus,portfolioTotals} from '../src/domain.ts';
import {prepareFreshBankImport,BankImportReviewRequired} from '../src/import-save.ts';
import {createPreviewApi} from '../src/preview-api.ts';
import type {OwnerChange,Snapshot} from '../src/types.ts';

type Import = Extract<OwnerChange,{kind:'importOwnerTransfer'}>;
const snapshot=():Snapshot=>({
 revision:'r',updatedAt:'',spreadsheetUrl:'',ownerPriorPeriodSchema:1,ownerAllocationSchema:1,
 bankReceiptSchema:1,bankReceipts:[],ownerReceiptSchema:1,ownerSchema:1,ownerTransfers:[],
 owners:[{id:'o',name:'Owner',bankName:'OWNER',active:true,email:'',notes:'',propertyNames:['House']}],
 months:[
  {id:'nov',label:'November 2026',month:'2026-11',properties:[{id:'nov:1',name:'House',manager:'',totalCents:80000,payments:[]}]},
  {id:'oct',label:'October 2026',month:'2026-10',properties:[{id:'oct:1',name:'House',manager:'',totalCents:50000,payments:[]}]},
 ]
});
const june={priorPeriod:'2026-06',propertyName:'House',amountCents:40000};
const july={priorPeriod:'2026-07',propertyName:'House',amountCents:30000};
const payment=(allocations:Import['allocations'],amountCents=200000):Import=>({
 kind:'importOwnerTransfer',ownerId:'o',bankName:'OWNER',monthId:'nov',reference:'XYZ123',date:'2026-11-04',
 account:'1234',accountIdentity:'10001234',currency:'USD',amountCents,source:'statement.csv',allocations
});

test('a four-month deposit preserves all 2,000 on the receipt and adds only 1,300 to monthly collections',()=>{
 const s=snapshot();
 const mixed=payment([june,{monthId:'oct',propertyId:'oct:1',amountCents:50000},july,{monthId:'nov',propertyId:'nov:1',amountCents:80000}]);
 owners.applyOwnerChange(s,mixed);
 const receipt=s.ownerTransfers![0];
 assert.equal(receipt.amountCents,200000);
 assert.equal(owners.ownerTransferRemaining(receipt),0);
 assert.deepEqual(receipt.allocations[0],june);
 assert.deepEqual(receipt.allocations[2],july);
 assert.match(receipt.note!,/\[Prior Period Payment - June 2026\] House: USD 400\.00/);
 assert.match(receipt.note!,/\[Prior Period Payment - July 2026\] House: USD 300\.00/);
 const properties=s.months.flatMap(m=>m.properties);
 assert.deepEqual(properties.map(propertyStatus),['Paid','Paid']);
 assert.deepEqual(properties.flatMap(p=>p.payments.map(r=>[r.amountCents,r.bankCents,r.bankDate,r.bundleCents])),
  [[80000,80000,'2026-11-04',200000],[50000,50000,'2026-11-04',200000]]);
 assert.equal(portfolioTotals(properties).received,130000);
 assert.equal(portfolioTotals(properties).excess,0);
 assert.deepEqual(prepareFreshBankImport(snapshot(),[mixed],s),[]);
});

test('a prior-only deposit never creates monthly rows and genuine excess stays with its month',()=>{
 const s=snapshot(),before=structuredClone(s.months);
 owners.applyOwnerChange(s,payment([june,july],70000));
 assert.deepEqual(s.months,before);
 assert.equal(owners.ownerTransferRemaining(s.ownerTransfers![0]),0);
 assert.throws(()=>owners.applyOwnerChange(s,payment([june,july],70000)),/already|duplicate/i);
 owners.applyOwnerChange(s,{...payment([june,{propertyId:'nov:1',amountCents:80001}],120001),reference:'XYZ124'});
 assert.equal(portfolioTotals(s.months[0].properties).excess,1);
});

test('resuming unallocated funds records the chosen month once, even on retry',()=>{
 const partial=snapshot();
 owners.applyOwnerChange(partial,payment([{propertyId:'nov:1',amountCents:80000}]));
 const resume={...payment([june]),transferId:partial.ownerTransfers![0].id,priorAllocatedCents:80000};
 const saved=structuredClone(partial);
 assert.deepEqual(prepareFreshBankImport(partial,[resume],saved),[resume]);
 owners.applyOwnerChange(saved,resume);
 owners.applyOwnerChange(saved,resume);
 assert.equal(owners.ownerTransferRemaining(saved.ownerTransfers![0]),80000);
 assert.deepEqual(saved.months,partial.months);
 assert.deepEqual(prepareFreshBankImport(partial,[resume],saved),[]);
 const other={...resume,allocations:[{...june,priorPeriod:'2026-07'}]};
 assert.throws(()=>prepareFreshBankImport(partial,[other],saved),BankImportReviewRequired);
 assert.throws(()=>owners.applyOwnerChange(saved,other),/changed|conflict/i);
 assert.throws(()=>owners.applyOwnerChange(saved,{...resume,priorAllocatedCents:120000,allocations:[{...july,amountCents:80001}]}),/remaining/i);
});

test('only confirmed older months and mapped properties are eligible, with no ambiguous targets',()=>{
 for(const allocations of [
   ...['2026-10','2026-11','2026-12','2025-13','2026-00','2026-6','1899-12',''].map(priorPeriod=>[{...june,priorPeriod}]),
   [june,{...june,propertyName:' HOUSE '}],[{...june,propertyName:'Unmapped'}],
   [{...june,monthId:'oct'}],[{...june,propertyId:'oct:1'}],[{...june,amountCents:0}]
 ]){
  const s=snapshot();
  assert.throws(()=>owners.applyOwnerChange(s,payment(allocations as Import['allocations'])));
  assert.deepEqual(s,snapshot());
 }
 const s=snapshot();
 owners.applyOwnerChange(s,payment([{...june,propertyName:' house ',priorPeriod:'2026-09'}]));
 assert.equal(s.ownerTransfers![0].allocations[0].propertyName,'House');
});

test('an older backend or newly added reporting month cannot silently absorb a historical split',()=>{
 const s=snapshot(),outdated=snapshot();
 delete outdated.ownerPriorPeriodSchema;
 assert.throws(()=>owners.applyOwnerChange(outdated,payment([june])),/update|deploy/i);
 assert.throws(()=>prepareFreshBankImport(s,[payment([june])],outdated),/update|deploy/i);
 const added=snapshot();
 added.months.push({id:'jun',label:'June 2026',month:'2026-06',properties:[]});
 assert.throws(()=>prepareFreshBankImport(s,[payment([june])],added),BankImportReviewRequired);
 const moved=snapshot();
 moved.months[0].properties[0].id='nov:17';
 const c=payment([june,{propertyId:'nov:1',amountCents:80000}]);
 assert.deepEqual(prepareFreshBankImport(s,[c],moved),[payment([june,{propertyId:'nov:17',amountCents:80000}])]);
});

test('historical draft amounts use exact cents and reject incomplete or malformed entries',()=>{
 const draft={propertyName:'House',priorPeriod:'2026-06',amount:'1,020.53'};
 assert.deepEqual(owners.parsePriorPeriods([draft]),[{...june,amountCents:102053}]);
 for(const amount of ['', '0','-5','1.005','1,2','1e3']){
  assert.throws(()=>owners.parsePriorPeriods([{...draft,amount}]));
 }
 assert.throws(()=>owners.parsePriorPeriods([{...draft,propertyName:''}]));
 assert.throws(()=>owners.parsePriorPeriods([{...draft,priorPeriod:''}]));
});

test('the local demo accepts a prior-only payment and returns the receipt on the next read',async()=>{
 const api=createPreviewApi(true),initial=await api.read();
 const owner=initial.owners![0];
 const change={...payment([{...june,propertyName:owner.propertyNames[0]}],40000),ownerId:owner.id,bankName:owner.bankName,monthId:initial.months[0].id};
 await api.save(initial.revision,[change]);
 const saved=await api.read();
 assert.equal(saved.ownerTransfers![0].allocations[0].priorPeriod,'2026-06');
 assert.deepEqual(saved.months,initial.months);
});
