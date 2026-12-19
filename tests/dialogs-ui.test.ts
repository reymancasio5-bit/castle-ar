import test, {before, after, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {createServer} from 'vite';

const previousWindow=globalThis.window, previousDocument=globalThis.document;
let server:any, root:any, Dialog:any, ImportWizard:any, ConfirmationProvider:any;
const month={id:'m',label:'November 2026',month:'2026-11',properties:[]};
const file=new File([[
  'Date,Arriving by date,Type,Listing,Currency,Amount,Paid out',
  '11/02/2026,11/09/2026,Payout,,CAD,,70.12',
  '11/02/2026,,Co-Host payout,Cedar Court,CAD,70.12,'
].join('\n')],'payouts.csv');
before(async()=>{
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
  const XLSX=vm.runInThisContext(readFileSync('public/vendor/xlsx.full.min.js','utf8')+'\nXLSX;');
  (globalThis as any).window={XLSX};
  (globalThis as any).document={body:{nodeType:1,children:[],style:{},createNodeMock:()=>null},activeElement:null,addEventListener(){},removeEventListener(){}};
  server=await createServer({cacheDir:'node_modules/.vite-dialogs-tests',optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,watch:null,hmr:false},appType:'custom'});
  ({ImportWizard}=await server.ssrLoadModule('/src/ImportWizard.tsx'));
  ({ConfirmationProvider}=await server.ssrLoadModule('/src/Confirmation.tsx'));
});
afterEach(async()=>{if(root)await act(async()=>root.unmount());root=undefined;});
after(async()=>{
  await server?.close();
  globalThis.window=previousWindow;
  globalThis.document=previousDocument;
  delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
});

test('a dialog announces its context only when a subtitle is present',async()=>{
  ({Dialog}=await server.ssrLoadModule('/src/App.tsx'));
  const show=(subtitle?:string)=>React.createElement(Dialog,{title:'Property',subtitle,onClose(){}},'Form');
  await act(async()=>{root=TestRenderer.create(show(month.label));});
  const dialog=()=>root.root.findByProps({role:'dialog'});
  assert.ok(dialog().props['aria-describedby']);
  assert.equal(dialog().findByProps({id:dialog().props['aria-describedby']}).children[0],month.label);
  await act(async()=>root.update(show()));
  assert.equal(dialog().props['aria-describedby'],undefined);
});

test('Excel import explains blockers, shows the destination and preserves the recipient across review and back',async()=>{
  const saved:any[]=[];
  const props={month,initialFile:file,initialListing:{name:'Cedar Court',manager:'Taylor',total:'66.03'},
    managers:[{id:'m',name:'Taylor',active:true}],airbnbRecipientSupported:true,
    onApply:async(changes:any)=>{saved.push(changes);},onClose(){}};
  await act(async()=>{root=TestRenderer.create(React.createElement(ConfirmationProvider,null,React.createElement(ImportWizard,props)));});
  const step=()=>root.root.findByProps({'aria-current':'step'});
  const next=()=>root.root.findByType('footer').findAllByType('button').at(-1);
  for(let i=0;i<100&&step().parent.children[0]===step();i++)await act(async()=>{await new Promise(r=>setTimeout(r,5));});
  assert.equal(step().parent.children[1],step());
  assert.equal(next().props.disabled,true);
  const hint=()=>root.root.findByProps({id:next().props['aria-describedby']});
  assert.ok(next().props['aria-describedby'],'a blocked action needs an explanation');
  assert.match(hint().children.join(' '),/recipient|received/i);
  const owner=()=>root.root.findByProps({type:'radio',value:'owner'});
  await act(async()=>owner().props.onChange({target:{value:'owner'}}));
  assert.equal(next().props.disabled,false);
  await act(async()=>next().props.onClick());
  assert.equal(step().parent.children[2],step());
  const review=root.root.findByProps({className:'import-review-heading'});
  assert.ok(review.findAllByType('p').some((p:any)=>p.children.includes('Taylor')),
    'review must identify who will manage a new property before saving');
  assert.equal(saved.length,0);
  await act(async()=>root.root.findByType('footer').findAllByType('button')[0].props.onClick());
  assert.equal(owner().props.checked,true);
  const amount=root.root.findByProps({inputMode:'decimal'});
  await act(async()=>amount.props.onChange({target:{value:''}}));
  const destination=()=>root.root.findByProps({'aria-label':'Import Destination'}).findByType('strong').children.join(' ');
  assert.match(destination(),/Bundle Matching/i);
  await act(async()=>amount.props.onChange({target:{value:'66.03'}}));
  assert.match(destination(),/Accounts Receivable/i);
  await act(async()=>next().props.onClick());
  await act(async()=>next().props.onClick());
  assert.equal(saved.length,1);
  assert.equal(saved[0][0].initialPayments[0].receivedBy,'owner');
});

test('the import dialog identifies the payment column and explains the date used for a Date-only file',async()=>{
  const initialFile=new File([[
    'Type,Date,Paid out,Details,Currency,Amount',
    'Payout,11/30/2026,480.00,,CAD,',
    'Co-host payout,11/29/2026,,,CAD,82.50'
  ].join('\n')],'cohost.csv');
  const props={month,initialFile,initialListing:{name:'Cedar Court',manager:'Taylor',total:'89'},
    managers:[{id:'m',name:'Taylor',active:true}],airbnbRecipientSupported:true,onClose(){}};
  await act(async()=>{root=TestRenderer.create(React.createElement(ConfirmationProvider,null,React.createElement(ImportWizard,props)));});
  for(let i=0;i<100&&!root.root.findAllByProps({className:'import-file-select'}).length;i++)await act(async()=>{await new Promise(r=>setTimeout(r,5));});
  const fileLabel=root.root.findByProps({className:'import-file-select'}).findByType('small').children.join('');
  assert.match(fileLabel,/Airbnb.*Amount.*F/);
  await act(async()=>root.root.findByProps({type:'radio',value:'castle'}).props.onChange());
  const review=root.root.findByType('footer').findAllByType('button').at(-1);
  assert.equal(review.props.disabled,false);
  await act(async()=>review.props.onClick());
  const table=root.root.findByProps({'aria-label':'Payment Changes'});
  assert.ok(table.findAllByType('td').some((td:any)=>td.children.includes('82.50')));
  assert.ok(table.findAllByType('td').some((td:any)=>td.children.includes('2026-11-30') &&
    td.findAllByType('small').some((note:any)=>/Payout Row Date/i.test(note.children.join('')))));
});
