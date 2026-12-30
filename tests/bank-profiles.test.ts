import test from 'node:test';
import assert from 'node:assert/strict';
import {BankImportReviewRequired,prepareFreshBankImport,saveRebuiltImport} from '../src/import-save.ts';
import {applyOwnerChange} from '../src/owners.ts';
import type {Change,PropertyOwner,Snapshot} from '../src/types.ts';
import type {BankDeposit} from '../src/bank-statement.ts';

const owner:PropertyOwner = {
  id:'bank-example', name:'SAMPLE SENDER', bankName:'SAMPLE SENDER', active:true,
  notes:'', email:'', propertyNames:['Maple 201'],
};
const snapshot = (owners:PropertyOwner[]=[]):Snapshot=>({
  bankReceiptSchema:1,bankReceipts:[],bankAccountSuffixSchema:1,
  ownerSchema:1,ownerAllocationSchema:1,ownerBankNamesSchema:1,ownerReceiptSchema:1,
  owners:structuredClone(owners),ownerTransfers:[],revision:'initial',updatedAt:'',spreadsheetUrl:'',
  months:[
    {id:'nov',month:'2026-11',label:'November',properties:[]},
    {id:'oct',month:'2026-10',label:'October',properties:[
      {id:'oct:4',name:'Maple 201',manager:'Team A',totalCents:3500,payments:[]},
      {id:'oct:7',name:'Maple 202',manager:'Team B',totalCents:2300,payments:[]},
    ]},
  ],
});
const profile = (value:PropertyOwner=owner):Extract<Change,{kind:'saveOwner'}>=>({kind:'saveOwner',owner:value});
const deposit:Extract<Change,{kind:'importOwnerTransfer'}> = {
  kind:'importOwnerTransfer',ownerId:owner.id,monthId:'nov',bankName:owner.bankName,
  account:'1234',accountIdentity:'1234',date:'2026-12-30',currency:'CAD',amountCents:3500,
  reference:'SYNTHETIC123',source:'example.csv',sourceRow:3,sheet:'Sheet1',
  allocations:[{monthId:'oct',propertyId:'oct:4',amountCents:3500}],
};
const batch = [profile(),deposit];

test('a proposed owner travels with the receipt through a cross-month row shift and a conflict retry',async()=>{
  const original=snapshot(),latest=structuredClone(original);
  latest.revision='fresh';
  latest.months[1].properties[0].id='oct:90';
  let calls=0;
  await saveRebuiltImport({
    read:async()=>calls?latest:original,
    save:async(revision,changes)=>{
      assert.deepEqual(changes[0],profile());
      if(!calls++)throw Object.assign(new Error('refresh'),{code:'CONFLICT'});
      assert.equal(revision,'fresh');
      assert.deepEqual(changes[1],{...deposit,allocations:[{monthId:'oct',propertyId:'oct:90',amountCents:3500}]});
      return latest;
    },
  },fresh=>prepareFreshBankImport(original,batch,fresh),async()=>{});
  assert.equal(calls,2);
  assert.deepEqual(original,snapshot());
  assert.deepEqual(latest.owners,[]);
  assert.deepEqual(latest.ownerTransfers,[]);
});

test('an already applied transfer suppresses all profile writes on replay',()=>{
  const original=snapshot(),latest=snapshot();
  applyOwnerChange(latest,profile());
  applyOwnerChange(latest,deposit);
  assert.deepEqual(prepareFreshBankImport(original,batch,latest),[]);
  assert.throws(()=>prepareFreshBankImport(original,[profile()],original),BankImportReviewRequired);
  assert.throws(()=>prepareFreshBankImport(original,[profile(),{...deposit,ownerId:'unrelated'}],original),BankImportReviewRequired);
});

test('an existing profile may add a statement alias or a property without disturbing other fields',()=>{
  const before={...owner,id:'old',bankName:'EARLIER ALIAS',notes:'Preserve this note',email:'test@example.com'};
  const original=snapshot([before]);
  const additions=[profile({...before,bankName:'EARLIER ALIAS\nSAMPLE SENDER'}),{...deposit,ownerId:before.id}];
  assert.deepEqual(prepareFreshBankImport(original,additions,structuredClone(original)),additions);
  const unassigned=snapshot([{...before,propertyNames:[]}]);
  const assignment=[profile(before),{...deposit,ownerId:before.id,bankName:before.bankName}];
  assert.deepEqual(prepareFreshBankImport(unassigned,assignment,structuredClone(unassigned)),assignment);
  for(const patch of [{notes:'New note'},{email:'other@example.com'},{active:false},{name:'Someone Else'},{bankName:'Another alias'}]){
    const latest=snapshot([{...before,...patch}]);
    assert.throws(()=>prepareFreshBankImport(original,additions,latest),BankImportReviewRequired);
  }
  for(const patch of [{notes:''},{name:'Someone Else'},{active:false},{bankName:owner.bankName}]){
    const changes=[profile({...before,bankName:'EARLIER ALIAS\nSAMPLE SENDER',...patch}),additions[1]];
    assert.throws(()=>prepareFreshBankImport(original,changes,original),BankImportReviewRequired);
  }
});

test('reject competing assignments, inactive aliases, changed balances and unsupported deployments',()=>{
  const original=snapshot();
  for (const other of [
    {...owner,id:'other',name:'Different Name',bankName:'Other Alias'},
    {...owner,id:'other',name:'Different Name',active:false,propertyNames:[]},
    {...owner,id:'other',bankName:'Other Alias',propertyNames:[]},
    {...owner,propertyNames:[]},
  ]) assert.throws(()=>prepareFreshBankImport(original,batch,snapshot([other])),BankImportReviewRequired);
  const latest=snapshot();
  latest.months[1].properties[0].totalCents=3400;
  assert.throws(()=>prepareFreshBankImport(original,batch,latest),BankImportReviewRequired);
  for(const schema of ['ownerAllocationSchema','ownerSchema']){
    assert.throws(()=>prepareFreshBankImport(original,batch,{...original,[schema]:undefined}),BankImportReviewRequired);
  }
});

test('only the reviewed properties and aliases attached to included deposits may be added',()=>{
  const original=snapshot();
  const both=profile({...owner,propertyNames:['Maple 201','Maple 202']});
  const second={...deposit,reference:'SYNTHETIC456',amountCents:2300,allocations:[{propertyId:'oct:7',monthId:'oct',amountCents:2300}]};
  assert.deepEqual(prepareFreshBankImport(original,[both,deposit,second],original),[both,deposit,second]);
  assert.throws(()=>prepareFreshBankImport(original,[both,deposit],original),BankImportReviewRequired);
  for(const patch of [{email:'extra@example.com'},{bankName:'SAMPLE SENDER\nUNREVIEWED'},{name:'Someone Else'},{id:'not-generated'}]){
    const invalid={...owner,...patch};
    assert.throws(()=>prepareFreshBankImport(original,[profile(invalid),{...deposit,ownerId:invalid.id}],original),BankImportReviewRequired);
  }
  assert.throws(()=>prepareFreshBankImport(original,[profile(),profile(),deposit],original),BankImportReviewRequired);
});

test('adding both the property and sender to an existing owner requires an exact owner name',()=>{
  const existing={...owner,bankName:'ORIGINAL ALIAS',propertyNames:[]};
  const original=snapshot([existing]);
  const update=[profile({...owner,bankName:'ORIGINAL ALIAS\nSAMPLE SENDER'}),deposit];
  assert.deepEqual(prepareFreshBankImport(original,update,original),update);
  const unrelated=snapshot([{...existing,name:'Someone Else'}]);
  const badUpdate=[profile({...owner,name:'Someone Else',bankName:'ORIGINAL ALIAS\nSAMPLE SENDER'}),deposit];
  assert.throws(()=>prepareFreshBankImport(unrelated,badUpdate,unrelated),BankImportReviewRequired);
});

test('a similar address or duplicate reporting month added after review invalidates the automated target',()=>{
  const name='Tor 23 Oak Boulevard Unit 201';
  const evidence:BankDeposit={
    ...deposit,kind:'owner',ownerName:owner.name,propertyReference:'23 Oak Blvd - unit 201',
    serviceMonth:'2026-10',statementTarget:{property:'23 Oak Blvd - unit 201',month:'October 2026'},
  };
  const mapped={...owner,propertyNames:[name]};
  for(const create of [true,false]){
    const original=snapshot(create?[]:[mapped]);
    original.months[1].properties[0].name=name;
    const changes=create?[profile(mapped),deposit]:[deposit];
    assert.deepEqual(prepareFreshBankImport(original,changes,original,[evidence]),changes);
    const latest=structuredClone(original);
    latest.months[1].properties.push({...latest.months[1].properties[0],id:'oct:14',name:'23 Oak Blvd #201'});
    assert.throws(()=>prepareFreshBankImport(original,changes,latest,[evidence]),BankImportReviewRequired);
    latest.months[1].properties.pop();
    latest.months.push({...latest.months[1],id:'other',properties:[]});
    assert.throws(()=>prepareFreshBankImport(original,changes,latest,[evidence]),BankImportReviewRequired);
  }
  const manual=snapshot([mapped]);
  manual.months[1].properties[0].name=name;
  const issue={...evidence,statementTarget:{...evidence.statementTarget!,issue:'Unclear source month'}};
  assert.deepEqual(prepareFreshBankImport(manual,[deposit],manual,[issue]),[deposit]);
});
