import test, {after,afterEach,before} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer,{act} from 'react-test-renderer';
import {createServer} from 'vite';
import type {Property,Snapshot,Payment} from '../src/types.ts';

let server:any, tree:any, App:any, ConfirmationProvider:any;
const previous = ['window','document','IS_REACT_ACT_ENVIRONMENT'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)] as const);
const text = (node:any):string=>typeof node==='string'?node:node.children?.map(text).join('')??'';
const noop = ()=>{};
const blank: Payment = {id:'123:5',type:'Airbnb',amountCents:null,payoutDate:'',bankDate:'',bankCents:null,bundleCents:null,verifiedByDaisy:false};
const property:Property = {id:'123:4',name:'Maple House',manager:'Team A',totalCents:10000,sourceArCents:2000,
  payments:[blank,{...blank,id:'123:6',type:'Owner',amountCents:4500,verifiedByDaisy:true},
  {...blank,id:'123:7',amountCents:3500,bundleCents:135000,bankDetails:'Checking 7865'}]};
const openApp = async (properties:Property[])=>{
  const snapshot:Snapshot = {revision:'demo',months:[{id:'123',month:'2026-11',label:'November 2026',properties}],
    updatedAt:'',spreadsheetUrl:'',recordEditingSchema:1,payToLandlordSchema:1,airbnbRecipientSchema:1,
    owners:[{id:'one',name:'Demo Owner',active:true,bankName:'',email:'',notes:'',propertyNames:['Maple House']}]};
  await act(async()=>{tree=TestRenderer.create(React.createElement(ConfirmationProvider,null,React.createElement(App,{
    api:{read:async()=>snapshot},configured:false
  })))});
  return tree.root;
};
const click=async(node:any)=>act(async()=>node.props.onClick());
const button=(root:any, label:string)=>root.findAllByType('button').find((node:any)=>text(node)===label);
const input=async(root:any,label:string,value:string)=>act(async()=>root.findByProps({'aria-label':label}).props.onChange({target:{value}}));
before(async()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true,document:{body:{style:{}},addEventListener:noop,removeEventListener:noop},
    window:{location:new URL('http://localhost/'),addEventListener:noop,removeEventListener:noop,sessionStorage:{getItem:()=>null,setItem:noop}}});
  server=await createServer({cacheDir:'node_modules/.vite-ledger-tests',server:{middlewareMode:true,watch:null,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true}});
  ({default:App}=await server.ssrLoadModule('/src/App.tsx'));
  ({ConfirmationProvider}=await server.ssrLoadModule('/src/Confirmation.tsx'));
});

test('Quick Guide opens from the toolbar and gives one short hint per task',async()=>{
  const root=await openApp([property]);
  await click(button(root,'Quick Guide'));
  const dialog=root.findByProps({role:'dialog'});
  const list=dialog.findByProps({className:'workflow-guide'});
  const tasks=list.findAllByType('li');
  assert.deepEqual(tasks.map((item:any)=>text(item.findByType('h3'))),
    ['Find A Property','Add Payment','Import Excel / CSV','Import Bank Statement','Review','Follow-Ups']);
  assert.match(text(tasks[3]),/Property and Reporting Month/);
  for(const task of tasks){
    const hint=text(task.findByType('p'));
    assert.ok(hint.trim().split(/\s+/).length<=15,hint);
  }
  assert.equal(dialog.findAllByType('p').length,tasks.length);
});
afterEach(async()=>{if(tree)await act(async()=>tree.unmount());tree=undefined;});
after(async()=>{
  await server?.close();
  for(const [key,descriptor] of previous) {
    if(descriptor)Object.defineProperty(globalThis,key,descriptor);
    else Reflect.deleteProperty(globalThis,key);
  }
});

test('property search, expansion and review distinguish a payment from a full bundle',async()=>{
  const root=await openApp([property]);
  await input(root,'Search properties','demo owner');
  const table = root.findByType('tbody');
  await click(table.findByProps({className:'expand-property'}));
  assert.match(text(table),/Sheet AR\s*20\.00/);
  assert.match(text(table),/1,350\.00/);
  assert.match(text(table),/Sheet Row 7/);
  assert.doesNotMatch(text(table),/Sheet Row 5/);
  await click(button(root,'Review'));
  const rows=()=>root.findAllByProps({className:'register-line register-item'});
  assert.equal(rows().length,1);
  assert.match(text(rows()[0]),/Checking 7865/);
  await input(root,'Filter by Daisy check','all');
  assert.equal(rows().length,2);
  await input(root,'Search properties','1,350.00');
  assert.equal(rows().length,1);
  await click(rows()[0]);
  const details=root.findAllByProps({className:'receipt-editor'}).filter((row:any)=>row.props.open);
  assert.equal(details.length,1);
  assert.match(text(details[0]),/Sheet Row 7/);
});

test('Add Payment fills only the balance due and previews without calling a write API',async()=>{
  const root=await openApp([property]);
  await click(root.findByType('tbody').findByProps({'aria-label':'Add payment for Maple House'}));
  const form=root.findByProps({role:'dialog'});
  await click(button(form,'Owner'));
  await click(button(form,'Use Outstanding Amount · 20.00'));
  assert.match(text(form),/Outstanding After Payment\s*0\.00/);
  assert.equal(form.findByProps({inputMode:'decimal',required:true}).props.value,'20.00');
  await click(button(form,'Airbnb'));
  await act(async()=>form.findByProps({type:'checkbox'}).props.onChange({target:{checked:true}}));
  assert.match(text(form),/Outstanding After Payment\s*20\.00/);
});

test('sorting and pagination retain the full filtered total and filters reset the page',async()=>{
  const items=Array.from({length:30},(_,i)=>({...property,name:'House '+(i+1),id:'id'+i,totalCents:10000+i*100,payments:[]}));
  const root=await openApp(items);
  assert.equal(root.findByType('tbody').findAllByType('tr').length,25);
  assert.match(text(root.findByType('tfoot')),/3,435\.00/);
  await click(button(root.findByType('thead'),'Outstanding'));
  assert.match(text(root.findByType('tbody').findAllByType('tr')[0]),/House 30/);
  await click(button(root,'Next'));
  assert.equal(root.findByType('tbody').findAllByType('tr').length,5);
  await input(root,'Search properties','House 29');
  assert.match(text(root.findByType('tbody')),/House 29/);
  assert.match(text(root.findByType('tfoot')),/128\.00/);
});
