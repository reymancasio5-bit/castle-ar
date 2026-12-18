import test, {before, after, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {createServer} from 'vite';
import type {OperationProgress} from '../src/operation-progress.ts';

let server:any, Notification:any, store:any, root:any;
const originalWindow=globalThis.window;
const intervals=new Set<()=>void>();
const timers=new Map<()=>void,number>();
const working:OperationProgress={
  id:1, title:'Saving Records', kind:'save', state:'working', startedAt:Date.now()-8000,
  label:'Waiting for server confirmation.'
};

before(async()=>{
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
  (globalThis as any).window={
    setInterval:(callback:()=>void)=>{intervals.add(callback);return callback;},
    clearInterval:(callback:()=>void)=>intervals.delete(callback),
    setTimeout:(callback:()=>void,ms:number)=>timers.set(callback,ms),
  };
  server=await createServer({cacheDir:'node_modules/.vite-notification-tests',optimizeDeps:{noDiscovery:true,include:[]},
    server:{middlewareMode:true,watch:null,hmr:false},appType:'custom'});
  ({ProgressNotification:Notification}=await server.ssrLoadModule('/src/UploadProgress.tsx'));
  store=await server.ssrLoadModule('/src/operation-progress.ts');
});
afterEach(async()=>{
  if(root)await act(async()=>root.unmount());
  root=undefined;
  assert.equal(intervals.size,0);
  for(const p of store.getProgress())store.dismissProgress(p.id);
  timers.clear();
});
after(async()=>{
  await server?.close();
  globalThis.window=originalWindow;
  delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
});

async function show(operation:OperationProgress){
  const card=React.createElement(Notification,{operation});
  await act(async()=>{if(root)root.update(card);else root=TestRenderer.create(card);});
}
const text=()=>JSON.stringify(root.toJSON());

test('waiting has elapsed time outside the status, no fake percent and no premature dismissal',async()=>{
  await show(working);
  const status=root.root.findByProps({role:'status'});
  assert.equal(status.findAllByProps({className:'progress-elapsed'}).length,0);
  assert.equal(root.root.findByProps({className:'progress-elapsed'}).props['aria-hidden'],'true');
  assert.equal(root.root.findByProps({role:'progressbar'}).props['aria-valuenow'],undefined);
  assert.equal(root.root.findAllByType('button').length,0);
  assert.equal(intervals.size,1);
  await show({...working,kind:'file',title:'Invoices.xlsx',label:'Reading Rows',completed:30,total:40,unit:'rows'});
  assert.equal(intervals.size,0);
  assert.equal(root.root.findByProps({role:'progressbar'}).props['aria-valuenow'],75);
  assert.match(text(),/Invoices.xlsx/);
});

test('the liquid level follows measured work and releases the level while waiting for the server',async()=>{
  const bar=()=>root.root.findByProps({role:'progressbar'});
  for(const [completed,percent] of [[0,0],[3,30],[8,80],[10,100]]){
    await show({...working,completed,total:10,unit:'rows'});
    assert.equal(bar().props['aria-valuenow'],percent);
    assert.equal(bar().props.style?.['--waterline'],(100-percent)+'%');
    assert.equal(bar().props['aria-valuetext'],completed+' of 10 rows');
  }
  await show(working);
  assert.equal(bar().props.style?.['--waterline'],undefined);
  assert.equal(bar().props['aria-valuetext'],undefined);
  assert.equal(intervals.size,1);
  await show({...working,state:'complete'});
  assert.equal(root.root.findAllByProps({role:'progressbar'}).length,0);
  assert.equal(intervals.size,0);
});

test('simultaneous transfers each clip the liquid to their own level',async()=>{
  const cards=[1,2].map(id=>React.createElement(Notification,{key:id,operation:{
    ...working,id,kind:'file',completed:id,total:4,unit:'files'
  }}));
  await act(async()=>{root=TestRenderer.create(React.createElement('aside',null,...cards));});
  const bars=root.root.findAllByProps({role:'progressbar'});
  assert.equal(bars.length,2);
  const ids=bars.map((bar:any)=>bar.findByType('clipPath').props.id);
  assert.notEqual(ids[0],ids[1]);
  bars.forEach((bar:any,i:number)=>{
    assert.equal(bar.findAllByProps({clipPath:'url(#'+ids[i]+')'}).length,1);
    assert.equal(bar.props['aria-valuenow'],(i+1)*25);
  });
});

test('review opens the pending decision and success clears its action and expires',async()=>{
  let approve!:()=>void,calls=0;
  const task=store.runProgress('Saving Records',async(report:any)=>{
    await new Promise<void>(resolve=>{approve=resolve;report({label:'Another edit',review:()=>{calls++;approve();}});});
  },undefined,'save');
  await show(store.getProgress()[0]);
  assert.match(text(),/Review Changes/);
  assert.equal(root.root.findAllByProps({role:'progressbar'}).length,0);
  await act(async()=>{root.root.findByType('button').props.onClick();await task;});
  assert.equal(calls,1);
  const complete=store.getProgress()[0];
  assert.equal(complete.review,undefined);
  await show(complete);
  assert.match(text(),/Records Saved/);
  assert.match(text(),/Google Sheets/);
  const timer=Array.from(timers).find(([,ms])=>ms===4000);
  assert.ok(timer);timer[0]();
  assert.equal(store.getProgress().length,0);
});

test('unconfirmed saves stay visible until dismissed without suggesting success or resubmitting',async()=>{
  await assert.rejects(store.runProgress('Saving Records',async(report:any)=>{
    report({label:'Sending',completed:1,total:1});
    throw Error('Check the spreadsheet before retrying.');
  },undefined,'save'));
  await show(store.getProgress()[0]);
  assert.equal(root.root.findAllByProps({role:'alert'}).length,1);
  assert.equal(root.root.findAllByProps({role:'progressbar'}).length,0);
  assert.match(text(),/Check the spreadsheet before retrying/);
  assert.doesNotMatch(text(),/Records Saved/);
  assert.equal(timers.size,0);
  await act(async()=>root.root.findByType('button').props.onClick());
  assert.equal(store.getProgress().length,0);
});

test('preview completion and file tasks never claim a live save',async()=>{
  await show({...working,state:'complete',label:'Complete',kind:'preview'});
  assert.match(text(),/Preview Updated/);
  assert.match(text(),/reload/);
  assert.doesNotMatch(text(),/Google Sheets/);
  await show({...working,state:'complete',label:'Complete',kind:'file'});
  assert.doesNotMatch(text(),/Google Sheets|Records Saved/);
});
