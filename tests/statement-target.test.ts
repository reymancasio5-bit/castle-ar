import test from 'node:test';
import assert from 'node:assert/strict';
import type {BankDeposit} from '../src/bank-statement.ts';
import {matchOwnerDeposits,ownerDepositSkipped} from '../src/owners.ts';
import type {Month, PropertyOwner, Payment} from '../src/types.ts';

const name='Tor 65 Example Blvd Unit 4010';
const other='Tor 65 Example Blvd Unit 4011';
const property=(id:string,name:string,payments:Payment[]=[])=>({id,name,manager:'',totalCents:340111,payments});
const november:Month={id:'nov',label:'November 2026',month:'2026-11',properties:[property('nov1',name)]};
const october:Month={id:'oct',label:'October 2026',month:'2026-10',properties:[property('oct1',name),property('oct2',other)]};
const owner:PropertyOwner={id:'profile',name:'Example Owner',bankName:'ORIGINAL PAYER',propertyNames:[name],email:'',notes:'',active:true};
const transfer:BankDeposit={
  kind:'owner',source:'matched.csv',ownerName:'TEST PAYER',amountCents:340111,currency:'CAD',account:'5864',accountIdentity:'5864',
  date:'2026-12-30',reference:'EXAMPLE100',serviceMonth:'2026-10',propertyReference:'65 Example Boulevard - unit 4010',
  statementTarget:{month:'October 2026',property:'65 Example Boulevard - unit 4010'}
};
const match=(rows:BankDeposit[],owners:PropertyOwner[]=[],month=october)=>
  matchOwnerDeposits(rows,november,owners,[],[november,month]);

test('unique explicit target proposes only the missing profile details and prefers the reporting month',()=>{
  const existing=structuredClone(owner);
  const [alias]=match([transfer],[existing]);
  assert.equal(alias.owner?.id,owner.id);
  assert.equal(alias.suggestion?.alias,true);
  assert.equal(alias.suggestion?.assign,false);
  assert.equal(alias.owner?.bankName,'ORIGINAL PAYER\nTEST PAYER');
  assert.equal(ownerDepositSkipped(alias),false);
  assert.deepEqual(alias.allocations,[{propertyId:'oct1',amountCents:340111}]);
  assert.deepEqual(existing,owner);
  const [linked]=match([transfer],[alias.owner!]);
  assert.equal(linked.suggestion,undefined);
  assert.deepEqual(linked.allocations,alias.allocations);
  const [assign]=match([{...transfer,ownerName:owner.bankName}],[{...owner,propertyNames:[other]}]);
  assert.equal(assign.suggestion?.assign,true);
  assert.equal(assign.suggestion?.alias,false);
  assert.deepEqual(assign.owner?.propertyNames,[other,name]);
});

test('partial payments share the outstanding amount and never spill into another unit or month',()=>{
  const rows=match([100000,240111,1].map((amountCents,i)=>({...transfer,reference:'EXAMPLE10'+i,amountCents})));
  assert.deepEqual(rows.map(row=>row.allocations),[
    [{propertyId:'oct1',amountCents:100000}],[{propertyId:'oct1',amountCents:240111}],[],
  ]);
  assert.match(rows[2].status,/no balance/i);
  assert.equal(rows[0].owner?.id,rows[1].owner?.id);
  assert.equal(ownerDepositSkipped(rows[2]),true);
  const [excess]=match([{...transfer,amountCents:340112}]);
  assert.equal(excess.allocations.length,0);
  assert.match(excess.status,/exceeds/i);
});

test('no amount-only fallback when unit, city, month, sender, reference or account is missing or in conflict',()=>{
  for(const patch of [
    {propertyReference:'65 Example Blvd'}, {propertyReference:'Mtl 65 Example Blvd Unit 4010'},
    {propertyReference:'65 Example Blvd - unit 410'}, {serviceMonth:'2026-09'}, {reference:''},
    {ownerName:'Unknown Owner'}, {accountIdentity:undefined}, {ownerName:''},
    {statementTarget:{...transfer.statementTarget!,issue:'Ambiguous column'}},
  ]){
    const [row]=match([{...transfer,...patch}],[{...owner,bankName:transfer.ownerName!}]);
    assert.deepEqual(row.allocations,[],JSON.stringify(patch));
    assert.equal(ownerDepositSkipped(row),true);
  }
  const [ambiguous]=match([transfer],[],{...october,properties:[...october.properties,property('oct3','Mtl 65 Example Blvd Unit 4010')]});
  assert.match(ambiguous.status,/several properties/i);
  assert.equal(ambiguous.suggestion,undefined);
  const [bundle]=match([transfer],[],{...october,properties:[{...property('b',name),bundleOnly:true}]});
  assert.equal(bundle.allocations.length,0);
});

test('cross-owner assignments, competing senders, inactive profiles and repeated references remain protected',()=>{
  const [conflict]=match([transfer],[owner,{...owner,id:'second',name:'Other',bankName:'TEST PAYER',propertyNames:[other]}]);
  assert.match(conflict.status,/different owner profiles/);
  const [inactive]=match([transfer],[{...owner,active:false}]);
  assert.match(inactive.status,/inactive/i);
  const competing=match([transfer,{...transfer,ownerName:'SECOND SENDER',reference:'EXAMPLE200'}]);
  assert.ok([conflict,inactive,...competing].every(row=>!row.suggestion&&!row.allocations.length));
  const [first,again]=match([transfer,{...transfer}]);
  assert.equal(first.allocations.length,1);
  assert.ok(again.duplicate);
  const inconsistent=match([transfer,{...transfer,amountCents:1}]);
  assert.ok(inconsistent.every(row=>row.duplicate&&!row.allocations.length));
});

test('only one matching manual payment at a zero balance can be reported as already recorded',()=>{
  const manual:Payment={id:'oct:363',type:'Owner',amountCents:340111,bankCents:null,bundleCents:null,bankDetails:'',bankDate:'',payoutDate:'',verifiedByDaisy:false};
  const paid={...october,properties:[property('oct1',name,[manual])]};
  const [recorded]=match([transfer],[],paid);
  assert.equal(recorded.recordedPaymentId,manual.id);
  assert.equal(ownerDepositSkipped(recorded),false);
  assert.equal(recorded.suggestion,undefined);
  assert.deepEqual(recorded.allocations,[]);
  const competitors=match([transfer,{...transfer,reference:'EXAMPLE200'}],[],paid);
  assert.ok(competitors.every(row=>!row.recordedPaymentId&&!row.allocations.length));
  const separateAccounts=match(['12345864','99995864'].map(accountIdentity=>({...transfer,accountIdentity})),[],paid);
  assert.ok(separateAccounts.every(row=>!row.recordedPaymentId&&!row.allocations.length));
  for(const totalCents of [340110,680222]){
    const [uncertain]=match([transfer],[],{...paid,properties:[{...paid.properties[0],totalCents}]});
    assert.equal(uncertain.recordedPaymentId,undefined);
    assert.equal(uncertain.allocations.length,0);
    assert.match(uncertain.status,/manual payment/);
  }
});
