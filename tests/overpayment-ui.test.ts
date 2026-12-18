import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer,{act} from 'react-test-renderer';
import {createServer} from 'vite';
import {sampleSnapshot} from '../src/sample.ts';

const label=(el:any):string=>typeof el==='string'?el:el.children?.map(label).join('')??'';
test('the dashboard separates credit, amount still due and coverage, including after filtering',async()=>{
 const server=await createServer({server:{middlewareMode:true,hmr:false},optimizeDeps:{noDiscovery:true},appType:'custom'});
 let tree:any;
 try{
  const {default:App}=await server.ssrLoadModule('/src/App.tsx');
  const {ConfirmationProvider}=await server.ssrLoadModule('/src/Confirmation.tsx');
  const snapshot=structuredClone(sampleSnapshot);
  const example=snapshot.months[0].properties[0];
  snapshot.months[0].properties=['Maple','Aspen','Birch'].map((name,i)=>({...example,id:name,name,totalCents:10000,
    payments:[{...example.payments[0],id:'payment-'+i,amountCents:[15000,8000,10000][i]}]}));
  const noop=()=>{};
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true,window:{location:new URL('http://localhost/'),addEventListener:noop,removeEventListener:noop,sessionStorage:{getItem:()=>null,setItem:noop}},document:{addEventListener:noop,removeEventListener:noop}});
  await act(async()=>{tree=TestRenderer.create(React.createElement(ConfirmationProvider,null,
   React.createElement(App,{api:{read:async()=>snapshot},configured:false})))});
  const root=tree.root;
  const metrics=()=>root.findAllByType('article').map(label);
  const rows=()=>root.findByType('tbody').findAllByType('tr').map(label);
  assert.ok(metrics().some((s:string)=>s.includes('Outstanding Balance20.00')));
  assert.ok(metrics().some((s:string)=>s.includes('Overpaid50.00')));
  assert.ok(metrics().some((s:string)=>s.includes('Amount Collected330.00')));
  assert.ok(label(root).includes('93.33%'));
  assert.ok(rows()[0].includes('50.00')&&!rows()[0].includes('-50.00'));
  const filter=async(status:string)=>act(async()=>root.findByProps({'aria-label':'Filter by status'}).props.onChange({target:{value:status}}));
  for(const [status,name] of [['overpaid','Maple'],['outstanding','Aspen'],['paid','Birch']]){
   await filter(status);
   assert.equal(rows().length,1);
   assert.ok(rows()[0].includes(name));
  }
 }finally{
  if(tree)await act(async()=>tree.unmount());
  await server.close();
 }
});
