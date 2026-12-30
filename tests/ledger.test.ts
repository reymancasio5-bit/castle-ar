import test from 'node:test';
import assert from 'node:assert/strict';
import {hasRecord, matchesPayment, matchesProperty, paymentLocation, preparePayment, propertyLink, sortedProperties, type ManualPayment} from '../src/ledger.ts';
import {paymentDraftToFields} from '../src/editor.ts';
import {prepareRecordChanges} from '../src/record-save.ts';
import type {Payment, Property, Snapshot} from '../src/types.ts';

const existing: Payment = {id:'42:5', type:'Owner', amountCents:3500, payoutDate:'', bundleCents:147500,
  bankDate:'2026-11-30', bankCents:3500, bankDetails:'Checking 2345',verifiedBySystem:true,verifiedByDaisy:true};
const property: Property = {id:'42:4', name:'Harbour 8',manager:'Team A',totalCents:10000,payments:[existing]};
const draft: ManualPayment = {type:'Owner', amount:'25.00', directToOwner:false, payoutDate:'',bundle:'',bankDetails:''};
const month = {id:'42',label:'November 2026',month:'2026-11',properties:[property]};
const sample:Snapshot = {months:[month],revision:'1',updatedAt:'',spreadsheetUrl:''};

test('partial payment projects the remaining balance and leaves the original verified receipt intact',()=>{
  const before = structuredClone(property);
  const {change,preview,possibleDuplicate} = preparePayment(property,draft);
  assert.equal(preview.difference,4000);
  assert.equal(possibleDuplicate,false);
  assert.deepEqual(change,{kind:'appendPayments',propertyId:'42:4',payments:[{type:'Owner',amountCents:2500}]});
  assert.deepEqual(property,before);
  const stale=structuredClone(sample);
  stale.months[0].properties[0].payments.push({...existing,id:'42:6'});
  assert.throws(()=>prepareRecordChanges(sample,[change],stale),/Payments for this property changed/);
});

test('a new row is supported without placeholders and the full bundle is only a reference',()=>{
  const {change,preview} = preparePayment({...property,payments:[]},{...draft,type:'Vrbo',amount:'100',bundle:'1,475.00',bankDetails:'Checking 2345',payoutDate:'2026-12-04'});
  assert.equal(preview.difference,0);
  assert.equal(preview.received,10000);
  assert.deepEqual(change.payments,[{type:'Vrbo',amountCents:10000,bundleCents:147500,bankDetails:'Checking 2345',payoutDate:'2026-12-04'}]);
});

test('direct owner payouts, returns and credits stay separate in payment projections',()=>{
  const amount = {...draft,type:'Airbnb' as const,amount:'122'};
  const direct = preparePayment(property,{...amount,directToOwner:true});
  assert.equal(direct.preview.difference,6500);
  assert.equal(direct.change.payments[0].receivedBy,'owner');
  const airbnb = preparePayment(property,amount).preview;
  assert.equal(airbnb.airbnbReturned,2200);
  assert.equal(airbnb.difference,-3500);
  assert.equal(preparePayment(property,{...draft,amount:'122'}).preview.difference,-5700);
});

test('duplicate warnings, invalid values and unsupported recipients are handled before submission',()=>{
  assert.equal(preparePayment(property,{...draft,amount:'35'}).possibleDuplicate,true);
  for (const patch of [{type:'' as const},{directToOwner:true},{amount:'-1'},{amount:'0'},{amount:'1,2'},{bundle:'-100'},{payoutDate:'2026-02-30'}])
    assert.throws(()=>preparePayment(property,{...draft,...patch}));
  assert.throws(()=>preparePayment({...property,bundleOnly:true},draft));
});

test('the register excludes empty slots but keeps a zero or a row with only evidence',()=>{
  const blank:Payment = {id:'42:6',type:'Airbnb',amountCents:null,payoutDate:'',bundleCents:null,bankDate:'',bankCents:null,verifiedByDaisy:false};
  assert.equal(hasRecord(blank),false);
  assert.ok(hasRecord({...blank,amountCents:0}));
  assert.ok(hasRecord({...blank,bankDetails:'Savings 7890'}));
  assert.ok(hasRecord({...blank,payoutDate:'2026-12-01'}));
});

test('auditor lookups find owners, bundles and accounts and retain the correct sheet coordinates',()=>{
  assert.ok(matchesProperty(property,'Demo Owner','demo'));
  assert.ok(matchesPayment(existing,'2345'));
  assert.ok(matchesPayment(existing,'$1,475.00'));
  assert.ok(matchesProperty(property,'','65.00'));
  assert.equal(matchesProperty(property,'','65.00',false),false);
  assert.equal(paymentLocation(existing.id,0),'Sheet Row 5');
  assert.equal(paymentLocation('unrelated',0),'Payment 1');
  const url='https://docs.google.com/spreadsheets/d/test-id/edit';
  assert.equal(propertyLink(url,property),url+'#gid=42&range=A4:L6');
  assert.equal(propertyLink('https://untrusted.invalid',property),undefined);
  assert.equal(propertyLink(url,{...property,id:'preview'}),undefined);
});

test('sorting leaves the underlying monthly order untouched and bank whitespace does not create an edit',()=>{
  const list=[property,{...property,totalCents:20000}];
  assert.equal(sortedProperties(list,{column:'Outstanding',ascending:false})[0],list[1]);
  assert.equal(list[0],property);
  const bankDetails='Checking 2345 ';
  assert.deepEqual(paymentDraftToFields({...existing,bankDetails},{amount:'35',payoutDate:'',bank:'35',bankDate:existing.bankDate,
    bundle:'1475',bankDetails,verifiedByDaisy:true}),{});
});
