import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import TestRenderer,{act} from 'react-test-renderer';
import {createServer,type ViteDevServer} from 'vite';
import type {MonthlyStatement} from '../src/monthly-statements.ts';
import type {Change,Snapshot} from '../src/types.ts';

const text=(node:any):string=>node==null?'':typeof node==='string'?node:Array.isArray(node)?node.map(text).join(' '):text(node.children);
const previous=globalThis.window;
let server:ViteDevServer,Import:any;
const context:any={Date,ArrayBuffer,Uint8Array,Uint16Array,Uint32Array,Buffer};
before(async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 server=await createServer({cacheDir:'node_modules/.vite-bank-monthly-tests',optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,watch:null,hmr:false},appType:'custom'});
 vm.runInNewContext(readFileSync('public/vendor/xlsx.full.min.js','utf8'),context);
 (globalThis as any).window={XLSX:context.XLSX};
 Import=(await server.ssrLoadModule('/src/BankStatementImport.tsx')).default;
});
after(async()=>{
 await server?.close();
 globalThis.window=previous;
 delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
});

const statements:MonthlyStatement[]=['Tor 111 Example St','Tor 222 Sample Rd'].map((property,index)=>({
 id:'record-'+index,property,owner:'Alex Morgan',payToCastleCents:[2525,1475][index],
 payToLandlordCents:0,paymentStatus:'',paymentDate:''
}));

// Both months contain the same listings and balances. A November posting belongs
// to the selected October statements even if November appears first in Sheets.
async function withUpload(t:test.TestContext,amount:number,read:(attempt:number,code?:string)=>Promise<MonthlyStatement[]>,knownOwner=false){
 const snapshot:Snapshot={
  revision:'initial',updatedAt:'',spreadsheetUrl:'',ownerSchema:1,ownerAllocationSchema:1,ownerBankNamesSchema:1,
  bankReceiptSchema:1,bankReceipts:[],ownerTransfers:[],ownerReceiptSchema:1,
  owners:knownOwner?[{id:'known',name:'Alex Morgan',bankName:'ALEX MORGAN',active:true,email:'',notes:'',propertyNames:[statements[0].property]}]:[],
  months:['November','October'].map((name,index)=>({
   id:'tab-'+index,label:name+' 2026',month:index?'2026-10':'2026-11',
   properties:statements.map((statement,i)=>({id:index+':'+i,name:statement.property,manager:'',totalCents:statement.payToCastleCents,payments:[]}))
  }))
 };
 const requested:string[]=[],submissions:Change[][]=[],batches:Change[][]=[];
 const monthlyStatements=async(month:string,code?:string)=>{requested.push(month);return read(requested.length,code);};
 const accessField={value:''};
 const onApply=async(changes:Change[],prepare:(latest:Snapshot)=>Change[])=>{
  submissions.push(changes);
  const latest=structuredClone(snapshot);
  latest.revision='refreshed';
  // Simulate unrelated row insertions between review and save.
  for(const property of latest.months[1].properties)property.id='fresh-'+property.id;
  batches.push(prepare(latest));
 };
 let root:any;
 await act(async()=>{
  root=TestRenderer.create(React.createElement(Import,{snapshot,month:snapshot.months[1],supported:true,onClose(){},onApply,monthlyStatements}),
   {createNodeMock:(element:any)=>element.type==='dialog'?{open:false,showModal(){this.open=true;},close(){this.open=false;}}:element.props.type==='password'?accessField:{value:''}});
 });
 t.after(async()=>{await act(async()=>root.unmount());});
 const xlsx=context.XLSX,book=xlsx.utils.book_new();
 xlsx.utils.book_append_sheet(book,xlsx.utils.aoa_to_sheet([
  ['Account Type','Account Number','Transaction Date','Cheque Number','Description 1','Description 2','CAD$','USD$'],
  ['Chequing','01234-0055555','2026-11-04','','e-Transfer - Autodeposit','ALEX MORGAN C1ABC2345',amount,null]
 ]),'Transactions');
 const file=new File([new Uint8Array(xlsx.write(book,{bookType:'xlsx',type:'array'}))],'November.xlsx');
 await act(async()=>{await root.root.findByProps({'aria-label':'Choose Bank Files'}).props.onChange({target:{files:[file]}});});
 assert.deepEqual(requested,['2026-10']);
 assert.equal(submissions.length,0);
 const copy=()=>text(root.toJSON()).replace(/\s+/g,' ');
 const button=(name:string)=>root.root.findAllByType('button').find((b:any)=>text(b).trim()===name);
 const click=async(name:string)=>{
  const target=button(name);
  assert.ok(target&&!target.props.disabled,name+' must be enabled. '+copy());
  await act(async()=>target.props.onClick());
 };
 return {requested,submissions,batches,copy,button,click,accessField,inputs:()=>root.root.findAllByType('input')};
}

for(const split of [false,true]){
 test('an unknown sender matches '+(split?'two statements in one receipt':'one open statement')+' in the selected month and survives fresh row IDs',async t=>{
  const ui=await withUpload(t,split?40:25.25,async attempt=>attempt===1?statements:statements.toReversed());
  assert.match(ui.copy(),/Airtable.*October 2026.*1 Owner Deposits Matched/);
  await ui.click('Review Owner Links');
  assert.match(ui.copy(),/Create Owner.*ALEX MORGAN/);
  assert.deepEqual(ui.requested,['2026-10']);
  assert.equal(ui.submissions.length,0);
  await ui.click('Confirm Links And Save');
  assert.deepEqual(ui.requested,['2026-10','2026-10']);
  assert.equal(ui.batches.length,1,ui.copy());
  const [profile,transfer]=ui.batches[0];
  assert.equal(ui.batches[0].length,2);
  assert.ok(profile.kind==='saveOwner'&&transfer.kind==='importOwnerTransfer');
  assert.equal(transfer.ownerId,profile.owner.id);
  assert.equal(transfer.reference,'C1ABC2345');
  assert.equal(transfer.date,'2026-11-04');
  assert.equal(transfer.monthId,'tab-1');
  assert.equal(transfer.amountCents,split?4000:2525);
  const selected=statements.slice(0,split?2:1);
  assert.deepEqual(profile.owner.propertyNames,selected.map(r=>r.property));
  assert.deepEqual(transfer.allocations,selected.map((r,i)=>({monthId:'tab-1',propertyId:'fresh-1:'+i,amountCents:r.payToCastleCents})));
 });
}

test('changed Airtable amounts invalidate the review before submitting any changes',async t=>{
 const ui=await withUpload(t,25.25,async attempt=>attempt===1?statements:[{...statements[0],payToCastleCents:2530},statements[1]]);
 await ui.click('Review Owner Links');
 await ui.click('Confirm Links And Save');
 assert.deepEqual(ui.requested,['2026-10','2026-10']);
 assert.match(ui.copy(),/Airtable statements changed/i);
 assert.equal(ui.button('Save Payments')?.props.disabled,true);
 assert.equal(ui.submissions.length,0);
});

test('a failed recheck keeps Airtable-assisted payments out of the save batch',async t=>{
 const ui=await withUpload(t,25.25,async attempt=>{if(attempt>1)throw Error('Offline');return statements;});
 await ui.click('Review Owner Links');
 await ui.click('Confirm Links And Save');
 assert.match(ui.copy(),/Unable to recheck Airtable/i);
 assert.equal(ui.submissions.length,0);
});

test('a unique amount without a matching sender requires confirmation before owner review',async t=>{
 const ui=await withUpload(t,25.25,async()=>statements.map(r=>({...r,owner:'Other Sender'})));
 assert.match(ui.copy(),/Verify that ALEX MORGAN paid for Other Sender/i);
 assert.equal(ui.button('Review Owner Links'),undefined);
 assert.equal(ui.button('Save Payments')?.props.disabled,true);
 await ui.click('Confirm Sender And Match');
 await ui.click('Review Owner Links');
 assert.equal(ui.submissions.length,0);
 await ui.click('Confirm Links And Save');
 assert.deepEqual(ui.requested,['2026-10','2026-10']);
 assert.equal(ui.batches.length,1,ui.copy());
 const [,transfer]=ui.batches[0];
 assert.ok(transfer.kind==='importOwnerTransfer');
 assert.equal(transfer.bankName,'ALEX MORGAN');
 assert.deepEqual(transfer.allocations,[{monthId:'tab-1',propertyId:'fresh-1:0',amountCents:2525}]);
});

test('an initial lookup failure warns the user and still allows an existing local owner mapping',async t=>{
 const ui=await withUpload(t,25.25,async()=>{throw Error('Offline');},true);
 assert.match(ui.copy(),/Airtable could not be reached for October 2026/i);
 await ui.click('Save 1 Payment Row');
 assert.deepEqual(ui.requested,['2026-10']);
 assert.equal(ui.batches.length,1,ui.copy());
 const [transfer]=ui.batches[0];
 assert.ok(transfer.kind==='importOwnerTransfer');
 assert.equal(transfer.ownerId,'known');
 assert.deepEqual(transfer.allocations,[{monthId:'tab-1',propertyId:'fresh-1:0',amountCents:2525}]);
});

function lookupError(code:string){return Object.assign(Error('private provider details'),{code});}

test('retry distinguishes an old workflow from a provider failure, then rematches the same upload',async t=>{
 const ui=await withUpload(t,25.25,async attempt=>{
  if(attempt===1)throw lookupError('BAD_REQUEST');
  if(attempt===2)throw lookupError('AIRTABLE_UNAVAILABLE');
  return statements;
 });
 assert.match(ui.copy(),/n8n workflow.*monthly statement/i);
 assert.doesNotMatch(ui.copy(),/private provider details|select the files again|access code/i);
 await ui.click('Retry Airtable');
 assert.match(ui.copy(),/could not verify.*October 2026/i);
 assert.doesNotMatch(ui.copy(),/private provider details|access code/i);
 await ui.click('Retry Airtable');
 assert.match(ui.copy(),/November.xlsx.*October 2026.*1 Owner Deposits Matched/);
 assert.equal(ui.button('Retry Airtable'),undefined);
 assert.deepEqual(ui.requested,['2026-10','2026-10','2026-10']);
 assert.equal(ui.submissions.length,0);
});

test('only a protected lookup asks for access and clears the input on each attempt',async t=>{
 const ui=await withUpload(t,25.25,async(attempt,code)=>{
  if(attempt===1)assert.equal(code,undefined);
  if(attempt===2)assert.equal(code,'first-try');
  if(attempt===3)assert.equal(code,'second-try');
  if(attempt<3)throw lookupError('STATEMENT_ACCESS_REQUIRED');
  return statements;
 });
 const hasPassword=()=>ui.inputs().some((el:any)=>el.props.type==='password');
 assert.equal(hasPassword(),true);
 ui.accessField.value='first-try';
 await ui.click('Connect And Retry');
 assert.equal(ui.accessField.value,'');
 assert.match(ui.copy(),/code was not accepted/i);
 assert.doesNotMatch(ui.copy(),/first-try|private provider details/);
 assert.equal(hasPassword(),true);
 ui.accessField.value='second-try';
 await ui.click('Connect And Retry');
 assert.equal(ui.accessField.value,'');
 assert.equal(hasPassword(),false);
 assert.match(ui.copy(),/1 Owner Deposits Matched/);
 assert.equal(ui.submissions.length,0);
});

test('retry suspends file replacement and saving until the new results arrive',async t=>{
 const lookup=Promise.withResolvers<MonthlyStatement[]>();
 const ui=await withUpload(t,25.25,async attempt=>{
  if(attempt===1)throw Error('Offline');
  return lookup.promise;
 },true);
 let pending:Promise<void>;
 await act(async()=>{pending=ui.button('Retry Airtable').props.onClick();});
 assert.equal(ui.button('Checking Airtable…')?.props.disabled,true);
 assert.equal(ui.button('Replace Files')?.props.disabled,true);
 assert.equal(ui.button('Save 1 Payment Row')?.props.disabled,true);
 await act(async()=>{lookup.resolve(statements);await pending;});
 assert.match(ui.copy(),/1 Owner Deposits Matched/);
 assert.equal(ui.submissions.length,0);
});

test('a failed save recheck can be retried without dropping the original files or committing stale matches',async t=>{
 const ui=await withUpload(t,25.25,async attempt=>{
  if(attempt===2)throw lookupError('STATEMENT_ACCESS_REQUIRED');
  return statements;
 });
 await ui.click('Review Owner Links');
 await ui.click('Confirm Links And Save');
 assert.equal(ui.button('Review Owner Links')?.props.disabled,true);
 ui.accessField.value='test';
 await ui.click('Connect And Retry');
 assert.equal(ui.submissions.length,0);
 await ui.click('Review Owner Links');
 await ui.click('Confirm Links And Save');
 assert.equal(ui.submissions.length,1);
 assert.equal(ui.requested.length,4);
});

test('an edited local allocation needs review again after a successful retry',async t=>{
 const ui=await withUpload(t,25.25,async attempt=>{if(attempt===1)throw Error('Offline');return statements;},true);
 const amount=()=>ui.inputs().find((el:any)=>el.props['aria-label']==='Allocate to Tor 111 Example St - October 2026');
 await act(async()=>amount().props.onChange({target:{value:'12.00'}}));
 assert.equal(ui.button('Save 1 Payment Row')?.props.disabled,false);
 await ui.click('Retry Airtable');
 assert.equal(ui.button('Save Payments')?.props.disabled,true);
 assert.match(ui.copy(),/edited owner allocation/i);
 await ui.click('Edit');
 assert.equal(amount().props.value,'12.00');
 assert.equal(ui.submissions.length,0);
});
