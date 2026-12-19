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

function airbnbListing():Property {
  const payment=template.payments[0];
  return {...template,name:'Cedar Court',totalCents:6603,payments:[
    {...payment,type:'Airbnb',receivedBy:'castle',amountCents:7012,bankCents:7012,bundleCents:50000},
  ]};
}

test('Castle keeps the 66.03 fee and returns the 4.09 Airbnb excess without changing the 70.12 receipt',()=>{
  const property=airbnbListing(),original=structuredClone(property);
  assert.equal(ar.overpaid(property),0);
  assert.equal(ar.balance(property),0);
  assert.equal(ar.netBalance(property),0);
  assert.equal(ar.propertyStatus(property),'Paid');
  assert.equal(ar.collected(property),7012);
  const totals=ar.portfolioTotals([property]);
  assert.equal(totals.received,7012);
  assert.equal(totals.covered,6603);
  assert.equal(totals.airbnbReturned,409);
  assert.equal(totals.payToLandlord,409);
  assert.equal(totals.excess,0);
  assert.equal(totals.creditCount,0);
  assert.equal(totals.dueCount,0);
  assert.equal(totals.progress,100);
  assert.deepEqual(property,original);
});

test('only the Castle Airbnb excess is returned, once per property, even with direct payouts and other credits',()=>{
  const p=airbnbListing(), first=p.payments[0];
  p.payments=[
    {...first,amountCents:4012,receivedBy:undefined},
    {...first,id:'second',amountCents:3000},
    {...first,id:'direct',amountCents:45000,receivedBy:'owner'},
    {...first,id:'other',type:'Vrbo',amountCents:120},
    {...first,id:'owner',type:'Owner',amountCents:100},
  ];
  p.payToLandlordCents=409;
  assert.equal(ar.overpaid(p),220);
  const totals=ar.portfolioTotals([p,{...p,bundleOnly:true}]);
  assert.equal(totals.airbnbReturned,409);
  assert.equal(totals.payToLandlord,409);
  assert.equal(totals.excess,220);
  assert.equal(totals.creditCount,1);
  p.payToLandlordCents=750;
  assert.equal(ar.portfolioTotals([p]).payToLandlord,750);
  assert.equal(ar.overpaid(p),220);
  p.totalCents=7100;
  assert.equal(ar.portfolioTotals([p]).airbnbReturned,0);
  assert.equal(ar.overpaid(p),132);
});

test('returns recalculate for fee changes, reversals, direct Airbnb payments and cents at the boundary',()=>{
  const p=airbnbListing(),first=p.payments[0];
  for(const [fee,returned,due] of [[0,7012,0],[7011,1,0],[7012,0,0],[7013,0,1]]){
    p.totalCents=fee;
    assert.equal(ar.portfolioTotals([p]).airbnbReturned,returned);
    assert.equal(ar.balance(p),due);
    assert.equal(ar.overpaid(p),0);
  }
  p.totalCents=6603;
  p.payments.push({...first,id:'reversal',type:'Vrbo',amountCents:-100});
  assert.equal(ar.portfolioTotals([p]).airbnbReturned,309);
  assert.equal(ar.balance(p),0);
  p.payments[1].type='Airbnb';
  p.payments[1].amountCents=-500;
  assert.equal(ar.portfolioTotals([p]).airbnbReturned,0);
  assert.equal(ar.balance(p),91);
  p.payments=[{...first,receivedBy:'owner'}];
  assert.equal(ar.portfolioTotals([p]).airbnbReturned,0);
  assert.equal(ar.balance(p),6603);
});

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
