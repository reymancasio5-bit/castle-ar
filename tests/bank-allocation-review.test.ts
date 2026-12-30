import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {createServer, type ViteDevServer} from 'vite';

let server: ViteDevServer;
const previousWindow = globalThis.window;
const text = (node:any):string => !node ? '' : typeof node === 'string' ? node :
  Array.isArray(node) ? node.map(text).join(' ') : text(node.children);
const field = (root:any, label:string) => root.findByProps({'aria-label':label});
const enter = (input:any, value:string) => act(async()=>input.props.onChange({target:{value}}));
const click = (button:any) => act(async()=>button.props.onClick());

before(async()=>{
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
  server=await createServer({cacheDir:'node_modules/.vite-bank-allocation-tests',
    optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,watch:null,hmr:false,ws:false},appType:'custom'});
  const context:any={Date,ArrayBuffer,Uint8Array,Uint16Array,Uint32Array,Buffer};
  vm.runInNewContext(readFileSync('public/vendor/xlsx.full.min.js','utf8'),context);
  (globalThis as any).window={XLSX:context.XLSX};
});
after(async()=>{
  await server.close();
  globalThis.window=previousWindow;
  delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
});

async function withImport(snapshot:any, lines:string[], run:(root:any,changes:()=>any[])=>Promise<void>,latest=snapshot,header='Date,Description,CAD$,Account'){
  const {default:Import}=await server.ssrLoadModule('/src/BankStatementImport.tsx');
  let tree:any, submitted:any[]=[];
  const file=new File([[header,...lines].join('\n')+'\n'],'review.csv');
  try {
    await act(async()=>{
      tree=TestRenderer.create(React.createElement(Import,{
        month:snapshot.months[0],snapshot,supported:true,onClose(){},
        onApply:async(changes:any[],prepare:any)=>{submitted=prepare(latest);assert.deepEqual(submitted,changes);},
      }),{createNodeMock:(el:any)=>el.type==='dialog'?{open:false,showModal(){this.open=true;},close(){this.open=false;}}:{value:''}});
    });
    await act(async()=>field(tree.root,'Choose Bank Files').props.onChange({target:{files:[file]}}));
    await run(tree.root,()=>submitted);
  } finally { if(tree)await act(async()=>tree.unmount()); }
}

const snapshot={
  revision:'r',updatedAt:'',spreadsheetUrl:'',bankReceiptSchema:1,bankAccountSuffixSchema:1,bankReceipts:[],
  ownerSchema:1,ownerAllocationSchema:1,ownerReceiptSchema:1,ownerTransfers:[],
};

test('single automatic payouts can be skipped and stay withheld after a stale filtered save',async()=>{
  const payments=[[4000,10000],[2500,2500],[2000,6000],[4000,6000],[7000,7000]]
    .map(([amountCents,bundleCents],i)=>({id:'row:'+i,type:'Airbnb',amountCents,bundleCents,
      bankDetails:'Checking 12345678',payoutDate:'2026-11-20',bankDate:'',bankCents:null,verifiedByDaisy:false}));
  const source={...snapshot,months:[{id:'nov',month:'2026-11',label:'November 2026',
    properties:[{id:'a',name:'Elm House',manager:'',totalCents:20000,payments}]}],
    bankReceipts:[{account:'5678',accountIdentity:'12345678',currency:'CAD',reference:'123456789011',
      source:'earlier.csv',platform:'Airbnb',date:'2026-11-23',amountCents:10000,
      allocations:[{monthId:'oct',propertyName:'Pine',bundleOnly:false,paymentIndex:0,amountCents:6000}]}]};
  const latest=structuredClone(source);
  latest.revision='updated';
  latest.months[0].properties[0].payments[1].payoutDate='2026-11-21';
  const lines=[100,25,60,70].map((n,i)=>'2026-11-23,AIRBNB PAYMENTS 12345678901'+(i+1)+','+n+'.00,12345678');
  for(const n of [1,2,3,4])lines.push('2026-11-23,e-Transfer - Autodeposit EXAMPLE OWNER C1ABC234'+n+',60.00,12345678');
  await withImport(source,lines,async(root,changes)=>{
    const single=()=>field(root,'Select Payout row:0 For 123456789011');
    const check=(box:any,checked:boolean)=>act(async()=>box.props.onChange({target:{checked}}));
    assert.equal(single().props.checked,true);
    await check(single(),false);
    assert.match(text(root.findByProps({'aria-label':'Platform Deposit Matches'})),/Skipped.*Apply Now\s*0\.00.*Unallocated\s*40\.00/);
    await enter(field(root,'Search Owner Deposits'),'C1ABC2341');
    await enter(field(root,'Search Platform Deposits'),'123456789013');
    await enter(field(root,'Find Payouts For 123456789013'),'elm');
    await check(field(root,'Select Payout row:2 For 123456789013'),false);
    const save=()=>root.findAllByType('button').find((b:any)=>text(b).startsWith('Save '));
    assert.equal(text(save()),'Save 3 Payment Rows');
    await click(save());
    assert.deepEqual(changes(),[]);
    assert.match(text(root.findByProps({role:'alert'})),/Records changed.*edited platform deposits are skipped/i);
    for(const label of ['Search Platform Deposits','Search Owner Deposits','Find Payouts For 123456789013']){
      assert.equal(field(root,label).props.value,'');
    }
    assert.equal(single().props.checked,false);
    assert.equal(field(root,'Select Payout row:3 For 123456789013').props.checked,false);
    assert.equal(text(save()),'Save 2 Payment Rows');
    await check(single(),true);
    await click(save());
    assert.deepEqual(changes().map(change=>change.paymentId),['row:0','row:1','row:4']);
  },latest);
});

test('owner fills respect previously staged deposits and keep original references when filtered',async()=>{
  const properties=['Elm','Pine','Maple','Spruce','Fir'].map(name=>({id:name,name,manager:'',totalCents:10000,payments:[]}));
  const source={...snapshot,months:[{id:'nov',month:'2026-11',label:'November 2026',properties}],
    owners:[{id:'a',name:'Example Owner',bankName:'EXAMPLE OWNER',propertyNames:properties.map(p=>p.name),active:true,email:'',notes:''}]};
  const lines=[1,2,3,4].map(n=>'2026-11-23,e-Transfer - Autodeposit EXAMPLE OWNER C1ABC234'+n+',60.00,12345678');
  await withImport(source,lines,async(root,changes)=>{
    const search=field(root,'Search Owner Deposits');
    const edit=()=>click(root.findAllByType('button').find((b:any)=>text(b).trim()==='Edit'));
    await enter(search,'C1ABC2343');
    await edit();
    await click(field(root,'Fill 60.00 For Elm - November 2026'));
    await enter(search,'C1ABC2341');
    await edit();
    await click(field(root,'Fill 40.00 For Elm - November 2026'));
    await enter(root.findByProps({placeholder:'Property, month or outstanding amount'}),'maple nov');
    assert.equal(field(root,'Allocate to Elm - November 2026').props.value,'40.00');
    await click(field(root,'Fill 20.00 For Maple - November 2026'));
    assert.match(text(root.findByProps({className:'owner-split-total'})),/Unallocated:\s*0.00/);
    assert.deepEqual(changes(),[]);
    await click(root.findAllByType('button').find((b:any)=>text(b)==='Save 3 Payment Rows'));
    assert.deepEqual(changes().map(c=>[c.reference,c.allocations.map((a:any)=>[a.propertyId,a.amountCents])]),[
      ['C1ABC2341',[['Elm',4000],['Maple',2000]]],['C1ABC2343',[['Elm',6000]]],
    ]);
  });
});

test('platform search keeps selections and uses the receipt remainder for partial matches',async()=>{
  const payments=[4000,6000].map((amountCents,i)=>({id:'row:'+i,type:'Airbnb',amountCents,bundleCents:10000,
    bankDetails:'Checking 12345678',payoutDate:'2026-11-20',bankDate:'',bankCents:null,verifiedByDaisy:false}));
  const source={...snapshot,months:[{id:'nov',month:'2026-11',label:'November 2026',
    properties:[{id:'a',name:'Elm House',manager:'',totalCents:10000,payments}]}],
    bankReceipts:[{account:'5678',accountIdentity:'12345678',currency:'CAD',reference:'123456789011',
      source:'earlier.csv',platform:'Airbnb',date:'2026-11-23',amountCents:10000,
      allocations:[{monthId:'oct',propertyName:'Pine',bundleOnly:false,paymentIndex:0,amountCents:6000}]}]};
  const lines=[1,2,3,4].map(n=>'2026-11-23,AIRBNB PAYMENTS 12345678901'+n+',100.00,12345678');
  await withImport(source,lines,async(root,changes)=>{
    const filter=field(root,'Search Platform Deposits');
    await enter(filter,'123456789011 $100.00');
    const find=field(root,'Find Payouts For 123456789011');
    await enter(find,'elm nov 40.00');
    assert.equal(root.findAllByProps({type:'checkbox'}).filter((n:any)=>n.props['aria-label']?.startsWith('Select Payout')).length,1);
    await act(async()=>field(root,'Select Payout row:0 For 123456789011').props.onChange({target:{checked:true}}));
    await enter(find,'no such payout');
    assert.match(text(root.findByProps({className:'bank-payout-totals'})),/Available\s*40\.00.*Unallocated\s*0\.00/);
    assert.deepEqual(changes(),[]);
    await enter(filter,'');
    await click(root.findAllByType('button').find((b:any)=>text(b)==='Save 1 Payment Row'));
    assert.equal(changes()[0].receipt.reference,'123456789011');
    assert.equal(changes()[0].paymentId,'row:0');
  });
});

const matchedHeader='Account Number: 5864\nTransaction Date,Description 1,Description 2,CAD$,Reference,Property,Reporting Month,Source Type';
const matchedLine=(sender:string,amount:string,reference:string,property:string)=>
  '2026-12-30,e-Transfer - Autodeposit,'+[sender,amount,reference,property,'October 2026','Deposit notification'].join(',');
const row3=matchedLine('EXAMPLE SENDER','3401.11','C1EXAMPLE01','65 Example Blvd - unit 4010');
const row4=matchedLine('SAMPLE PAYER','150','C1EXAMPLE02','11 Maple Court');
const address='Tor 65 Example Blvd Unit 4010';
function matchedSource(){
  const properties=[
    {id:'42:362',name:address,manager:'',totalCents:340111,payments:[] as any[]},
    {id:'42:365',name:'Tor 11 Maple Ct',manager:'',totalCents:15000,payments:[] as any[]},
  ];
  return {...snapshot,ownerBankNamesSchema:1,owners:[] as any[],months:[
    {id:'43',month:'2026-11',label:'November 2026',properties:properties.map(p=>({...p,id:p.id.replace('42:','43:'),payments:[]}))},
    {id:'42',month:'2026-10',label:'October 2026',properties}
  ]};
}
function button(root:any,label:string){
  const b=root.findAllByType('button').find((n:any)=>text(n).trim()===label);
  assert.ok(b,'Missing '+label+' in '+text(root).slice(-1000));
  assert.equal(b.props.disabled,false,label+' was disabled: '+text(root).slice(-550));
  return b;
}
const manualPayment={id:'42:363',type:'Owner',amountCents:340111,bundleCents:null,bankDetails:'',payoutDate:'',bankCents:null,bankDate:'',verifiedByDaisy:false};

test('matched CSV recognizes the existing manual row and stages only the other October transfer, without sender setup',async()=>{
  const source=matchedSource();
  source.months[1].properties[0].payments.push(manualPayment);
  const original=structuredClone(source);
  await withImport(source,[row3,row4],async(root,changes)=>{
    const rows=root.findAllByProps({className:'owner-payment-review'});
    assert.equal(rows.length,2,text(root).slice(-700));
    assert.match(text(rows[0]),/Already Recorded.*Tor 65 Example Blvd Unit 4010.*October 2026.*Sheet Row 363/i);
    assert.equal(rows[0].findAllByProps({type:'checkbox'}).length,0);
    const details=rows[0].findByProps({className:'bank-memo'});
    assert.equal(details.type,'details');
    assert.ok(!details.props.open);
    assert.match(text(details),/Statement Details.*Row 3.*review\.csv.*e-Transfer/);
    assert.match(text(rows[0].findByType('header')),/EXAMPLE SENDER.*C1EXAMPLE01.*3,401\.11/);
    assert.doesNotMatch(text(rows),/Unknown owner/i);
    assert.match(text(rows[1]),/Matched By Property And Month.*Tor 11 Maple Ct.*October 2026/i);
    assert.equal(rows[1].findByProps({type:'checkbox'}).props.checked,false);
    await click(button(root,'Review Owner Links'));
    assert.deepEqual(changes(),[]);
    const confirmation=text(root.findByProps({className:'owner-links-confirm'}));
    assert.match(confirmation,/SAMPLE PAYER/);
    assert.doesNotMatch(confirmation,/EXAMPLE SENDER/);
    await click(button(root,'Confirm Links And Save'));
    const [profile,transfer]=changes();
    assert.equal(changes().length,2,text(root).slice(-850));
    assert.equal(profile.kind,'saveOwner');
    assert.deepEqual(profile.owner.propertyNames,['Tor 11 Maple Ct']);
    assert.equal(profile.owner.bankName,'SAMPLE PAYER');
    assert.equal(transfer.kind,'importOwnerTransfer');
    assert.equal(transfer.ownerId,profile.owner.id);
    assert.deepEqual([transfer.date,transfer.account,transfer.monthId,transfer.sourceRow,transfer.reference,transfer.amountCents],
      ['2026-12-30','5864','42',4,'C1EXAMPLE02',15000]);
    assert.deepEqual(transfer.allocations,[{propertyId:'42:365',monthId:'42',amountCents:15000}]);
    assert.deepEqual(source,original);
  },source,matchedHeader);
});

test('one sender can pay two properties and skipping one removes its proposed link',async()=>{
  const source=matchedSource();
  const lines=[row3,row4.replace('SAMPLE PAYER','EXAMPLE SENDER')];
  for(const skip of [false,true]){
    await withImport(source,lines,async(root,changes)=>{
      await click(button(root,'Review Owner Links'));
      await click(button(root,'Back To Payments'));
      if(skip)await act(async()=>root.findAllByProps({className:'owner-payment-review'})[1].findByProps({type:'checkbox'}).props.onChange({target:{checked:true}}));
      await click(button(root,'Review Owner Links'));
      await click(button(root,'Confirm Links And Save'));
      const [profile,...receipts]=changes();
      assert.equal(receipts.length,skip?1:2,text(root).slice(-700));
      assert.deepEqual(profile.owner.propertyNames,skip?[address]:[address,'Tor 11 Maple Ct']);
      assert.ok(receipts.every(r=>r.kind==='importOwnerTransfer'&&r.ownerId===profile.owner.id));
      assert.deepEqual(receipts[0].allocations,[{propertyId:'42:362',monthId:'42',amountCents:340111}]);
    },source,matchedHeader);
  }
});

test('a manual payment added during review prevents a duplicate and refreshes the existing-row message',async()=>{
  const source=matchedSource(),latest=structuredClone(source);
  latest.months[1].properties[0].payments.push(manualPayment);
  await withImport(source,[row3],async(root,changes)=>{
    await click(button(root,'Review Owner Links'));
    await click(button(root,'Confirm Links And Save'));
    assert.deepEqual(changes(),[]);
    assert.match(text(root.findByProps({role:'alert'})),/Records changed/);
    assert.match(text(root),/Already Recorded.*Sheet Row 363/);
    assert.ok(root.findAllByType('button').find((b:any)=>text(b)==='Save Payments').props.disabled);
  },latest,matchedHeader);
});

test('a matched transfer keeps its original sender and shows the amount being applied after edits',async()=>{
  const source=matchedSource();
  source.owners.push({id:'owner1',name:'Existing Owner',bankName:'ANOTHER NAME',email:'',notes:'',active:true,propertyNames:[address]});
  await withImport(source,[row3],async(root,changes)=>{
    const label='Allocate to '+address+' - October 2026';
    assert.equal(root.findAllByProps({'aria-label':label}).length,0);
    assert.match(text(root),/After Import.*Paid/);
    await click(button(root,'Edit'));
    assert.equal(root.findAllByProps({placeholder:'Search saved statement names'}).length,0);
    assert.equal(field(root,label).props.value,'3401.11');
    await enter(field(root,label),'1400');
    await click(button(root,'Review Owner Links'));
    assert.match(text(root.findByProps({className:'owner-links-confirm'})),/Apply\s+CAD\s+1,400\.00\s+of\s+3,401\.11/);
    await click(button(root,'Confirm Links And Save'));
    const [profile,receipt]=changes();
    assert.equal(profile.owner.id,'owner1');
    assert.equal(profile.owner.bankName,'ANOTHER NAME\nEXAMPLE SENDER');
    assert.equal(receipt.amountCents,340111);
    assert.equal(receipt.allocations[0].amountCents,140000);
  },source,matchedHeader);
});

test('a missing sender stays editable across keystrokes and a known sender needs no new profile',async()=>{
  const source=matchedSource();
  source.owners.push({id:'owner1',name:'Existing Owner',bankName:'EXAMPLE SENDER',email:'',notes:'',active:true,propertyNames:[address]});
  await withImport(source,[row3.replace('EXAMPLE SENDER','')],async(root,changes)=>{
    await click(button(root,'Edit'));
    const name=()=>root.findByProps({placeholder:'Search saved statement names'});
    await enter(name(),'E');
    assert.equal(name().props.readOnly,false);
    await enter(name(),'EXAMPLE SENDER');
    await click(button(root,'Save 1 Payment Row'));
    assert.deepEqual(changes().map(row=>row.kind),['importOwnerTransfer']);
    assert.equal(changes()[0].bankName,'EXAMPLE SENDER');
    assert.equal(changes()[0].allocations[0].propertyId,'42:362');
  },source,matchedHeader);
});
