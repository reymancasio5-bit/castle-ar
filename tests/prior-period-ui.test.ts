import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import TestRenderer,{act} from 'react-test-renderer';
import {createServer} from 'vite';
import {applyOwnerChange,ownerTransferRemaining} from '../src/owners.ts';
import {collected,propertyStatus} from '../src/domain.ts';
import type {OwnerChange,OwnerTransfer,Snapshot} from '../src/types.ts';

const text=(node:any):string=>node==null?'':typeof node==='string'?node:Array.isArray(node)?node.map(text).join(' '):text(node.children);
const snapshot=():Snapshot=>({
 revision:'r',updatedAt:'',spreadsheetUrl:'',bankReceiptSchema:1,bankReceipts:[],ownerSchema:1,
 ownerReceiptSchema:1,ownerAllocationSchema:1,ownerPriorPeriodSchema:1,ownerTransfers:[],
 owners:[{id:'owner',name:'Demo Owner',bankName:'DEMO OWNER',propertyNames:['House'],email:'',notes:'',active:true}],
 // Newest first. The historical cutoff must use the earliest loaded month.
 months:[
  {id:'nov',month:'2026-11',label:'November 2026',properties:[{id:'nov:1',name:'House',totalCents:80000,manager:'',payments:[]}]},
  {id:'oct',month:'2026-10',label:'October 2026',properties:[{id:'oct:1',name:'House',totalCents:50000,manager:'',payments:[]}]},
 ],
});

async function withReview(initial:Snapshot,run:(ui:ReturnType<typeof controls>)=>Promise<void>){
 const server=await createServer({
  cacheDir:'node_modules/.vite-prior-period-tests',optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,watch:null,hmr:false,ws:false},appType:'custom',
 });
 const context:any={Date,ArrayBuffer,Uint8Array,Uint16Array,Uint32Array,Buffer};
 vm.runInNewContext(readFileSync('public/vendor/xlsx.full.min.js','utf8'),context);
 const previous=globalThis.window;
 (globalThis as any).window={XLSX:context.XLSX};
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 let tree:any;
 try{
  const {default:Import}=await server.ssrLoadModule('/src/BankStatementImport.tsx');
  const {default:Owners}=await server.ssrLoadModule('/src/PropertyOwners.tsx');
  let state=initial;
  const onApply=async(changes:OwnerChange[],prepare:(latest:Snapshot)=>OwnerChange[])=>{
   const fresh=prepare(structuredClone(state));
   assert.deepEqual(fresh,changes);
   const next=structuredClone(state);
   for(const change of fresh)applyOwnerChange(next,change);
   state=next;
  };
  const showImport=(initialOwnerTransfer?:OwnerTransfer)=>React.createElement(Import,{snapshot:state,month:state.months[0],initialOwnerTransfer,supported:true,onClose(){},onApply});
  const history=()=>act(async()=>tree.update(React.createElement(Owners,{
   snapshot:state,monthId:'nov',onDirtyChange(){},onAllocateReceipt:(transfer:OwnerTransfer)=>tree.update(showImport(transfer)),
  })));
  await act(async()=>{tree=TestRenderer.create(showImport(),{createNodeMock:(el:any)=>el.type==='dialog'?{open:false,showModal(){this.open=true},close(){this.open=false}}:{value:''}});});
  const file=new File(['Account Number,Transaction Date,Description 1,Description 2,USD$\n12345678,2026-11-16,e-Transfer - Autodeposit,DEMO OWNER DEMO7000,2000.00\n'],'deposit.csv');
  await act(async()=>tree.root.findByProps({'aria-label':'Choose Bank Files'}).props.onChange({target:{files:[file]}}));
  const ui=controls(tree,()=>state,history);
  await ui.click('Edit');
  await run(ui);
 }finally{
  if(tree)await act(async()=>tree.unmount());
  await server.close();
  globalThis.window=previous;
  delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
 }
}

function controls(tree:any,state:()=>Snapshot,history:()=>Promise<void>){
 const field=(label:string)=>tree.root.findByProps({'aria-label':label});
 const button=(label:string)=>tree.root.findAllByType('button').find((node:any)=>text(node).trim()===label);
 const save=()=>tree.root.findAllByType('button').find((node:any)=>text(node).startsWith('Save '));
 const click=(label:string)=>act(async()=>{
  const target=button(label);
  assert.ok(target&&!target.props.disabled,`Expected an enabled "${label}" button`);
  target.props.onClick();
 });
 const change=(label:string,value:string)=>act(async()=>field(label).props.onChange({target:{value}}));
 const add=async(index:number,month:string,amount:string)=>{
  await click('Add Prior Period Payment');
  await change('Prior Period Month '+index,month);
  await change('Prior Period Amount '+index,amount);
 };
 const submit=async()=>{
  assert.equal(save().props.disabled,false,text(tree.toJSON()));
  const before=state();
  await act(async()=>save().props.onClick());
  assert.notEqual(state(),before,text(tree.toJSON()));
 };
 return {tree,field,button,save,click,change,add,submit,state,history};
}

test('a November deposit can pay June and July plus both loaded months without creating an overpayment',async()=>withReview(snapshot(),async ui=>{
 await ui.change('Allocate to House - October 2026','500');
 await ui.change('Allocate to House - November 2026','800');
 await ui.add(1,'2026-06','400');
 assert.equal(ui.field('Prior Period Month 1').props.max,'2026-09');
 assert.equal(ui.field('Prior Period Property 1').props.value,'House');
 await ui.add(2,'2026-10','300');
 assert.equal(ui.save().props.disabled,true,'October already has a reporting month');
 await ui.change('Prior Period Month 2','2026-07');
 await ui.change('Prior Period Amount 2','300.01');
 assert.equal(ui.save().props.disabled,true,'all allocations share one receipt limit');
 await act(async()=>ui.field('Remove Prior Period Payment 2').props.onClick());
 const totals=()=>text(ui.tree.root.findByProps({className:'owner-split-total'}));
 assert.match(totals(),/Unallocated:\s*300\.00/);
 await ui.add(2,'2026-07','300');
 assert.match(totals(),/Apply Now:\s*2,000\.00.*Unallocated:\s*0\.00/);
 assert.equal(text(ui.save()),'Save 4 Allocations');
 await ui.submit();
 const state=ui.state(),receipt=state.ownerTransfers![0];
 assert.equal(state.ownerTransfers!.length,1);
 assert.equal(receipt.amountCents,200000);
 assert.equal(ownerTransferRemaining(receipt),0);
 assert.deepEqual(state.months.map(m=>[collected(m.properties[0]),propertyStatus(m.properties[0])]),[[80000,'Paid'],[50000,'Paid']]);
 await ui.history();
 const history=ui.tree.root.findByProps({className:'owner-history'});
 const entries=history.findAllByType('p').filter((p:any)=>p.parent===history).map(text).join(' ');
 assert.match(entries,/June 2026.*400\.00/);
 assert.match(entries,/July 2026.*300\.00/);
 assert.match(entries,/Prior Period Payment/);
 assert.equal(ui.button('Allocate Remaining'),undefined);
}));

test('a deposit entirely for prior periods can be saved in two passes with no matching monthly row',async()=>{
 const initial=snapshot();
 initial.owners![0].propertyNames=['Former House','Former Condo'];
 await withReview(initial,async ui=>{
  await ui.add(1,'2026-06','1200');
  assert.equal(ui.save().props.disabled,true,'a split needs an explicit property when there are multiple choices');
  await ui.change('Prior Period Property 1','Former House');
  assert.equal(text(ui.save()),'Save 1 Allocation');
  await ui.submit();
  const first=ui.state().ownerTransfers![0];
  assert.equal(ownerTransferRemaining(first),80000);
  await ui.history();
  await ui.click('Allocate Remaining');
  await ui.add(1,'2026-07','800');
  await ui.change('Prior Period Property 1','Former Condo');
  await ui.submit();
  const state=ui.state(),receipt=state.ownerTransfers![0];
  assert.equal(state.ownerTransfers!.length,1);
  assert.equal(receipt.id,first.id);
  assert.deepEqual(receipt.allocations,[
   {priorPeriod:'2026-06',propertyName:'Former House',amountCents:120000},
   {priorPeriod:'2026-07',propertyName:'Former Condo',amountCents:80000},
  ]);
  assert.equal(ownerTransferRemaining(receipt),0);
  assert.deepEqual(state.months,initial.months);
 });
});

test('older backends retain ordinary allocations without offering a prior period save',async()=>{
 const initial=snapshot();
 delete initial.ownerPriorPeriodSchema;
 await withReview(initial,async ui=>{
  assert.equal(ui.button('Add Prior Period Payment'),undefined);
  await ui.change('Allocate to House - November 2026','800');
  await ui.submit();
  assert.equal(ownerTransferRemaining(ui.state().ownerTransfers![0]),120000);
 });
});

test('changing the statement owner clears previously reviewed prior periods',async()=>{
 const initial=snapshot();
 initial.owners!.push({...initial.owners![0],id:'owner2',name:'Another Owner',bankName:'ANOTHER OWNER'});
 await withReview(initial,async ui=>{
  await ui.add(1,'2026-07','2000');
  assert.equal(ui.save().props.disabled,false);
  const sender=ui.tree.root.find((node:any)=>node.type==='input'&&node.props.value==='DEMO OWNER');
  await act(async()=>sender.props.onChange({target:{value:'ANOTHER OWNER'}}));
  assert.equal(ui.tree.root.findAllByProps({'aria-label':'Prior Period Month 1'}).length,0);
  assert.equal(ui.save().props.disabled,true);
 });
});
