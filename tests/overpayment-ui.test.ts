import assert from 'node:assert/strict';
import test,{after} from 'node:test';
import React from 'react';
import TestRenderer,{act} from 'react-test-renderer';
import {createServer} from 'vite';
import {sampleSnapshot} from '../src/sample.ts';
import type {Property} from '../src/types.ts';

const label=(el:any):string=>typeof el==='string'?el:el.children?.map(label).join('')??'';
const example=sampleSnapshot.months[0].properties[0];
const change=async(root:any,name:string,value:string)=>act(async()=>root.findByProps({'aria-label':name}).props.onChange({target:{value}}));
const server=await createServer({server:{middlewareMode:true,watch:null,hmr:false},optimizeDeps:{noDiscovery:true},appType:'custom'});
after(()=>server.close());

async function withDashboard(properties:Property[],check:(root:any)=>Promise<void>){
 const globals=['IS_REACT_ACT_ENVIRONMENT','window','document'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)] as const);
 let tree:any;
 try{
  const {default:App}=await server.ssrLoadModule('/src/App.tsx');
  const {ConfirmationProvider}=await server.ssrLoadModule('/src/Confirmation.tsx');
  const snapshot=structuredClone(sampleSnapshot);
  snapshot.payToLandlordSchema=1;
  snapshot.recordEditingSchema=1;
  snapshot.months[0].properties=properties;
  const noop=()=>{};
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true,window:{location:new URL('http://localhost/'),addEventListener:noop,removeEventListener:noop,sessionStorage:{getItem:()=>null,setItem:noop}},document:{body:{style:{}},addEventListener:noop,removeEventListener:noop}});
  await act(async()=>{tree=TestRenderer.create(React.createElement(ConfirmationProvider,null,
   React.createElement(App,{api:{read:async()=>snapshot},configured:false})))});
  await check(tree.root);
 }finally{
  if(tree)await act(async()=>tree.unmount());
  for(const [key,previous] of globals){
   if(previous)Object.defineProperty(globalThis,key,previous);
   else Reflect.deleteProperty(globalThis,key);
  }
 }
}

test('the dashboard separates credit, amount still due and coverage, including after filtering',async()=>{
 const properties:Property[]=['Maple','Aspen','Birch'].map((name,i)=>({...example,id:name,name,totalCents:10000,
    payments:[{...example.payments[0],type:i===0?'Owner':'Airbnb',id:'payment-'+i,amountCents:[15000,8000,10000][i]}]}));
 await withDashboard(properties,async root=>{
  const metrics=()=>root.findAllByType('article').map(label);
  const rows=()=>root.findByType('tbody').findAllByType('tr').map(label);
  assert.ok(metrics().some((s:string)=>s.includes('Outstanding Balance20.00')));
  assert.ok(metrics().some((s:string)=>s.includes('Overpaid50.00')));
  assert.ok(metrics().some((s:string)=>s.includes('Amount Collected330.00')));
  assert.ok(label(root).includes('93.33%'));
  assert.ok(rows()[0].includes('50.00')&&!rows()[0].includes('-50.00'));
  for(const [status,name] of [['overpaid','Maple'],['outstanding','Aspen'],['paid','Birch']]){
   await change(root,'Filter by status',status);
   assert.equal(rows().length,1);
   assert.ok(rows()[0].includes(name));
  }
 });
});

test('the dashboard shows the Airbnb return as paid to the landlord and recalculates while editing',async()=>{
 const name='Cedar Court';
 const property:Property={...example,name,totalCents:6603,payments:[
  {...example.payments[0],type:'Airbnb',receivedBy:'castle',amountCents:7012}
 ]};
 await withDashboard([property],async root=>{
  const metrics=label(root.findByProps({'aria-label':'Monthly Totals'}));
  assert.match(metrics,/Amount Collected\s*70\.12/);
  assert.match(metrics,/Outstanding Balance\s*0\.00/);
  assert.match(metrics,/Overpaid\s*0\.00/);
  assert.match(label(root),/Returned To Landlords\s*4\.09/);
  await change(root,'Filter by status','overpaid');
  assert.ok(label(root).includes('No matching properties'));
  await change(root,'Filter by status','paid');
  const headers=root.findByType('thead').findAllByType('th').map(label);
  const cells=(section:string)=>root.findByType(section).findAllByType('td').map(label);
  const row=cells('tbody');
  assert.ok(row[headers.indexOf('Property')].includes(name));
  assert.equal(row[headers.indexOf('Status')],'Paid');
  assert.equal(row[headers.indexOf('Collected')],'70.12');
  assert.equal(row[headers.indexOf('Outstanding')],'0.00');
  assert.match(row[headers.indexOf('Pay To Landlord')],/^4\.09\s*Returned/);
  assert.equal(cells('tfoot')[headers.indexOf('Pay To Landlord')],'4.09');
  const mobile=label(root.findByProps({className:'property-mobile-card'}));
  assert.ok(mobile.includes(name));
  assert.match(mobile,/Pay To Landlord\s*4\.09\s*Returned/);
  assert.doesNotMatch(mobile,/Overpaid/);

  await act(async()=>root.findByProps({'aria-label':'Open '+name}).props.onClick());
  const drawer=()=>label(root.findByProps({role:'dialog'}));
  assert.match(drawer(),/Returned To Landlord\s*4\.09/);
  assert.match(drawer(),/Kept By Castle\s*66\.03/);
  assert.doesNotMatch(drawer(),/Overpaid/);
  await change(root,'Airbnb 1 payment amount','72.50');
  assert.match(drawer(),/Returned To Landlord\s*6\.47/);
  await change(root,'Property expected amount','70.00');
  assert.match(drawer(),/Returned To Landlord\s*2\.50/);
  assert.match(drawer(),/Kept By Castle\s*70\.00/);
  await change(root,'Payment 1 type','Vrbo');
  assert.match(drawer(),/Overpaid\s*2\.50/);
  assert.doesNotMatch(drawer(),/Returned To Landlord\s*2\.50/);
 });
});
