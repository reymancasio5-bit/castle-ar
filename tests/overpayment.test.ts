import test from 'node:test';
import assert from 'node:assert/strict';
import * as ar from '../src/domain.ts';
import {sampleSnapshot} from '../src/sample.ts';
import {loadWorkspaceLocation} from '../src/workspace-location.ts';
import {loadPreferences} from '../src/preferences.ts';
import type {Property} from '../src/types.ts';

const template=sampleSnapshot.months[0].properties[0];
function listing(totalCents:number,amountCents:number):Property {
  return {...template,totalCents,payToLandlordCents:450,payments:[
    {...template.payments[0],type:'Owner',amountCents,bundleCents:45000},
    {...template.payments[1],type:'Airbnb',receivedBy:'owner',amountCents:60000}
  ]};
}

test('excess receipts remain collected and never reduce another listing’s outstanding',()=>{
  const excess=listing(10000,15000),short=listing(10000,8000);
  assert.equal(ar.balance(excess),0);
  assert.equal(ar.overpaid(excess),5000);
  assert.equal(ar.collected(excess),15000);
  assert.equal(ar.propertyStatus(excess),'Overpaid');
  assert.equal(ar.propertyStatus(short),'Partially Paid');
  const totals=ar.portfolioTotals([excess,short,{...listing(0,70000),bundleOnly:true}]);
  assert.equal(totals.total,20000);
  assert.equal(totals.received,23000);
  assert.equal(totals.outstanding,2000);
  assert.equal(totals.excess,5000);
  assert.equal(totals.progress,90);
});
test('zero expected, edits and reversals adjust the credit without modifying the actual receipts',()=>{
  const p=listing(0,800);
  assert.equal(ar.balance(p),0);
  assert.equal(ar.overpaid(p),800);
  p.totalCents=800;
  assert.equal(ar.propertyStatus(p),'Paid');
  assert.equal(ar.overpaid(p),0);
  p.payments[0].amountCents=null;
  assert.equal(ar.propertyStatus(p),'Unpaid');
  assert.equal(ar.balance(p),800);
  assert.equal(ar.overpaid(p),0);
});
test('collection progress cannot round away a small unpaid balance',()=>{
  assert.equal(ar.balance(listing(0,200)),0);
  assert.ok(ar.portfolioTotals([listing(2000000,1999999),listing(0,900)]).progress<100);
  assert.equal(ar.portfolioTotals([listing(100,110)]).progress,100);
  assert.equal(ar.portfolioTotals([listing(0,200)]).progress,0);
});
test('the Overpaid filter survives a reload',()=>{
  const storage={getItem:()=>JSON.stringify({status:'overpaid',defaultStatus:'overpaid'}),setItem(){}};
  const state=loadWorkspaceLocation({view:'overview',status:'all',manager:'all',monthId:'',search:''},'',storage);
  assert.equal(state.status,'overpaid');
  assert.equal(loadPreferences(storage).defaultStatus,'overpaid');
});
