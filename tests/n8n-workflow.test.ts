import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { workflows } from '../n8n/build.mjs';
import { createApi, validateEndpoint } from '../src/api.ts';
import { balance, systemStatus } from '../src/domain.ts';

const generated = workflows();
const main = generated['castle-monthly-ar.json'];
const maintenance = generated['castle-sheet-maintenance.json'];
const url = 'https://automation.example.com/webhook/castle-monthly-ar';
// Mirror the self-hosted runner's hardened prototype APIs as well as
// its default empty allowlist for Node.js modules.
const runnerPrelude='Object.getPrototypeOf=Reflect.getPrototypeOf=()=>({});\n';
function cell(value:any) {
  const key = typeof value === 'number' ? 'numberValue' : typeof value === 'boolean' ? 'boolValue' : 'stringValue';
  return {effectiveValue:{[key]:value}};
}
function fixture():any {
  return {properties:{timeZone:'America/Toronto'},sheets:[{
    properties:{sheetId:0,title:'October 2026',gridProperties:{rowCount:1000,columnCount:17}},
    data:[{rowData:[
      ['AM FILTER'], ['Team A'],
      ['Account Manager','Property Name','','Amount','Platform Payout Time','Payout Bundle Amount','Bank Details','Bank Received Time','Bank Received Amount','Verify By System','Verify By Daisy'],
      ['Team B','Elm','Total Payment',150],
      ['','','AR',150]
    ].map(row=>({values:row.map(cell)}))}]
  }]};
}

// Execute the exported Code nodes, keeping n8n's per-node run indexes and
// replacing just the external HTTP calls with synthetic REST responses.
function session(flow:any=main) {
  const history:Record<string,any[]> = {};
  function run(name:string, input:any, mode='webhook') {
    const node = flow.nodes.find((item:any)=>item.name===name);
    const code = node.parameters.jsCode;
    const results = history[name]??=[];
    const context = {
      require:(name:string)=>{throw new Error("Module '"+name+"' is disallowed");},
      TextEncoder, $execution:{mode}, $runIndex:results.length,
      $prevNode:{name:mode==='manual'?'Format Monthly Sheets':'Check A2 Selectors'},
      $input:{first:()=>({json:input})},
      $:(label:string)=>({first:(_output=0,index=0)=>({json:history[label][index]})})
    };
    const output = vm.runInNewContext(runnerPrelude+'(function(){\n'+code+'\n})()',context);
    const value=output.length?JSON.parse(JSON.stringify(output[0].json)):null;
    results.push(value);
    return value;
  }
  function record(name:string, value:any){(history[name]??=[]).push(value);return value;}
  function start(body:any, grid:any) {
    const settings=run('Castle Settings',{body:{payload:JSON.stringify(body)}});
    if(settings.route==='respond')return settings;
    grid.spreadsheetId=settings.spreadsheetId;
    return run('Castle Engine',record('Read Workbook',structuredClone(grid)));
  }
  function commit(response:any,grid:any) {
    const next=run('Check Commit',record('Commit Batch',response));
    return next.route==='read'?run('Castle Engine',record('Read Workbook',grid)):next;
  }
  function ask(response:any) {
    const next=run('Collect Replies',record('Ask OpenAI',response));
    return run('Castle Engine',next);
  }
  return {start,commit,ask,run};
}
function apply(grid:any,plan:any) {
  for (const r of plan.batch.requests) {
    if (r.addSheet) grid.sheets.push({properties:r.addSheet.properties,data:[{rowData:[]}]});
    if (r.appendDimension) {
      const {sheetId,dimension,length}=r.appendDimension;
      grid.sheets.find((s:any)=>s.properties.sheetId===sheetId).properties.gridProperties[dimension==='ROWS'?'rowCount':'columnCount']+=length;
    }
    if (r.insertDimension) {
      const {sheetId,startIndex,endIndex}=r.insertDimension.range;
      const data=grid.sheets.find((s:any)=>s.properties.sheetId===sheetId).data[0].rowData;
      data.splice(startIndex,0,...Array.from({length:endIndex-startIndex},()=>({values:[]})));
    }
    if (r.updateCells) {
      const {start,rows}=r.updateCells;
      const data=grid.sheets.find((s:any)=>s.properties.sheetId===start.sheetId).data[0].rowData;
      rows.forEach((row:any,i:number)=>{
        const cells=(data[start.rowIndex+i]??={values:[]}).values;
        row.values.forEach((v:any,j:number)=>{
          cells[start.columnIndex+j]=v.userEnteredValue?.formulaValue ? {userEnteredValue:v.userEnteredValue} :
            {effectiveValue:v.userEnteredValue,effectiveFormat:v.userEnteredFormat};
        });
      });
    }
  }
}

test('Pay To Landlord survives a reload and never becomes a payment, AR or a bundle',()=>{
  const grid=fixture();
  const read=()=>session().start({action:'read'},grid).reply.snapshot;
  const before=read(), existing=before.months[0].properties[0];
  assert.equal(before.payToLandlordSchema,1);
  const save=(changes:any[],requestId:string)=>session().start({requestId,revision:read().revision,changes},grid);
  const add={kind:'addProperty',monthId:'0',name:'Oak',manager:existing.manager,totalCents:0,payToLandlordCents:23456};
  const edit={kind:'setPayToLandlord',propertyId:existing.id,amountCents:1200};
  const plan=save([add,edit],'save-landlord-amounts');
  assert.equal(plan.route,'write',plan.reply?.error?.message);
  assert.equal(plan.batch.requests.filter((r:any)=>r.appendDimension?.dimension==='COLUMNS').length,1);
  apply(grid,plan);
  const after=read(),[elm,oak]=after.months[0].properties;
  assert.deepEqual(elm,{...existing,payToLandlordCents:1200});
  assert.equal(oak.payToLandlordCents,23456);
  assert.equal(balance(oak),0);
  assert.deepEqual(oak.payments,[]);
  const clear=save([{...edit,amountCents:0}],'clear-landlord-amount');
  apply(grid,clear);
  assert.deepEqual(read().months[0].properties[0],existing);
  assert.notEqual(after.revision,read().revision);
  assert.equal(read().months[0].properties[1].payToLandlordCents,23456);
  for(const changes of [[edit,edit],[{...edit,amountCents:-1}],[{...add,name:'Birch',payToLandlordCents:1.01}],[{...add,name:'Maple',bundleOnly:true}]]){
    assert.equal(save(changes,'invalid-landlord-amount').reply.error.code,'VALIDATION');
  }
});

test('landlord writes cannot replace unrelated data or formulas in column R',()=>{
  for(const value of [cell('manual'),cell(0),{userEnteredValue:{formulaValue:'=""'}}]){
    const grid=fixture();
    grid.sheets[0].properties.gridProperties.columnCount=18;
    grid.sheets[0].data[0].rowData[3].values[17]=value;
    const before=session().start({action:'read'},grid).reply.snapshot;
    const plan=session().start({requestId:'protect-other-cells',revision:before.revision,changes:[
      {kind:'setPayToLandlord',propertyId:before.months[0].properties[0].id,amountCents:12345}
    ]},grid);
    assert.equal(plan.route,'respond');
    assert.equal(plan.reply.error.code,'CONFLICT');
  }
});

test('the site uses the persistent production route for repeated webhook calls',()=>{
  const window:any={};
  vm.runInNewContext(readFileSync(new URL('../public/config.js',import.meta.url),'utf8'), {window});
  const endpoint=window.CASTLE_CONFIG.n8nWebhookUrl;
  if(!endpoint)return; // The legacy configuration has no n8n destination.
  const trigger=main.nodes.find((node:any)=>node.type==='n8n-nodes-base.webhook');
  assert.ok(new URL(validateEndpoint(endpoint)).pathname.endsWith('/webhook/'+trigger.parameters.path));
});
test('both workflows preserve SHA-256 revisions without enabling modules on the task runner',()=>{
  for(const flow of [main,maintenance]){
    const source=flow.nodes.find((node:any)=>['Castle Engine','Plan Maintenance'].includes(node.name)).parameters.jsCode;
    const digest=vm.runInNewContext(runnerPrelude+'(function(){\n'+source.slice(0,source.indexOf('let workbook;'))+'\nreturn castleHash;})()',{
      TextEncoder, $:()=>({first:()=>({json:{spreadsheetId:'example'}})}),
      require:(name:string)=>{throw new Error("Module '"+name+"' is disallowed");}
    });
    for(const value of ['', 'abc', '75 rue d’Été 🏠', 'X'.repeat(55), 'Y'.repeat(56), 'Z'.repeat(64), '東京'.repeat(50000)]){
      assert.equal(digest(value),createHash('sha256').update(value).digest('hex'));
    }
  }
});
test('the importable workflows are current and all exported Code nodes compile',()=>{
  for(const [file,flow] of Object.entries(generated)) {
    const source=readFileSync(new URL('../n8n/'+file,import.meta.url),'utf8');
    assert.deepEqual(JSON.parse(source), flow, 'Run npm run workflow to refresh '+file);
    assert.doesNotMatch(source,/script\.google\.com|UrlFetchApp|PropertiesService|LockService|CacheService|OPENAI_API_KEY/);
    const names=new Set(flow.nodes.map((n:any)=>n.name));
    for(const [from,links] of Object.entries(flow.connections) as any){
      assert.ok(names.has(from));
      for(const link of links.main.flat())assert.ok(names.has(link.node));
    }
    for(const node of flow.nodes as any) {
      if(node.parameters.jsCode)new vm.Script('(function(){\n'+node.parameters.jsCode+'\n})()');
      if(node.type.endsWith('httpRequest'))assert.equal(node.parameters.authentication,'predefinedCredentialType');
    }
  }
});
test('webhook validates request shape and refuses unknown operations, stale revisions and bad data',()=>{
  const data=fixture();
  for (const body of [{action:'format'},{action:'read',spreadsheetId:'other'},{action:'status'},null,[]]) {
    assert.equal(session().start(body,data).reply.error.code,'BAD_REQUEST');
  }
  const save={requestId:'save-test-1',revision:'0'.repeat(64),changes:[{kind:'setTotal',propertyId:'0:4',amountCents:1000}]};
  assert.equal(session().start(save,data).reply.error.code,'CONFLICT');
  assert.equal(session().start({...save,changes:[]},data).reply.error.code,'VALIDATION');
  const bad=fixture();bad.sheets[0].data[0].rowData[3].values[3]=cell('oops');
  assert.equal(session().start({action:'read'},bad).reply.error.code,'SOURCE_DATA');
});
test('atomic batch writes once, records a receipt, and returns only the reread sheet',()=>{
  const data=fixture(), before=session().start({action:'read'},data).reply.snapshot;
  const save={requestId:'save-test-1',revision:before.revision,changes:[{kind:'setTotal',propertyId:'0:4',amountCents:12500}]};
  const server=session(),plan=server.start(save,data);
  assert.equal(plan.route,'write');
  assert.ok(plan.batch.requests[0].addSheet.properties.hidden);
  const other=session(), concurrent=other.start({...save,requestId:'save-test-2'},data);
  assert.deepEqual(plan.batch.requests[1].addNamedRange,concurrent.batch.requests[1].addNamedRange);
  apply(data,plan);
  const after=server.commit({spreadsheetId:data.spreadsheetId,replies:[]},data).reply.snapshot;
  assert.equal(after.months[0].properties[0].totalCents,12500);
  assert.notEqual(after.revision,before.revision);
  assert.equal(other.commit({error:{code:400}},data).reply.error.code,'BUSY');
  assert.equal(session().start(save,data).reply.snapshot.revision,after.revision);
  assert.equal(session().start({...save,revision:after.revision},data).reply.error.code,'REQUEST_ID_REUSED');
  assert.equal(session().start({action:'status',requestId:save.requestId},data).reply.snapshot.revision,after.revision);
  assert.equal(session().start({action:'status',requestId:'missing-id'},data).reply.pending,true);
  const next=session(),second=next.start({...save,requestId:'save-test-3',revision:after.revision},data);
  assert.equal(second.batch.requests[1].deleteNamedRange.namedRangeId,plan.batch.requests[1].addNamedRange.namedRange.namedRangeId);
  assert.equal(next.commit({spreadsheetId:data.spreadsheetId,replies:[]},{error:{code:502}}).reply.error.code,'SAVED_REFRESH_FAILED');
});
test('confirmed n8n owner payments repeat the bundle on both properties and reconcile each share only once',()=>{
  const data=fixture(),rows=data.sheets[0].data[0].rowData;
  rows.push(...structuredClone(rows.slice(2)));
  rows[6].values[1]=cell('Oak');
  const before=session().start({action:'read'},data).reply.snapshot;
  const owner={id:'o',name:'Ada',bankName:'ADA',email:'',notes:'',active:true,propertyNames:['Elm','Oak']};
  const transfer={kind:'importOwnerTransfer',ownerId:'o',monthId:'0',account:'0123',accountIdentity:'1000123',
    currency:'CAD',date:'2026-11-04',reference:'REF2026',source:'bank.csv',bankName:'ADA',
    amountCents:22500,allocations:[{propertyId:'0:4',monthId:'0',amountCents:12500},{propertyId:'0:7',monthId:'0',amountCents:10000}]};
  const body={requestId:'owner-save-1',revision:before.revision,changes:[{kind:'saveOwner',owner},transfer]};
  const server=session(),plan=server.start(body,data);
  assert.equal(plan.route,'write');
  apply(data,plan);
  const after=server.commit({spreadsheetId:data.spreadsheetId,replies:[]},data).reply.snapshot;
  const properties=after.months[0].properties;
  assert.deepEqual(properties.map(balance),[2500,5000]);
  const payments=properties.flatMap((p:any)=>p.payments);
  assert.deepEqual(payments.map((p:any)=>[p.bundleCents,p.amountCents,p.bankCents,systemStatus(p)]),
    [[22500,12500,12500,'Matched'],[22500,10000,10000,'Matched']]);
  assert.equal(session().start(body,data).reply.snapshot.ownerTransfers.length,1);
});
test('provider errors cannot authorize AI calls or cause another save',()=>{
  const data=fixture(), revision=session().start({action:'read'},data).reply.snapshot.revision;
  const server=session();
  server.start({requestId:'save-test-1',revision,changes:[{kind:'setTotal',propertyId:'0:4',amountCents:12500}]},data);
  assert.equal(server.commit({error:'connection lost'},data).reply.error.code,'WRITE_UNCONFIRMED');
  const assistant=session();
  const plan=assistant.start({operation:'assistant',requestId:'assistant-1',monthId:'0',message:'Show property records'},data);
  assert.equal(plan.route,'write');
  assert.equal(assistant.commit({error:{code:400}},data).reply.error.code,'ASSISTANT_BUSY');
});
test('assistant reserves once across two tool rounds, deduplicates and keeps responses off the sheet',()=>{
  const data=fixture(),server=session();
  const body={operation:'assistant',requestId:'assistant-1',monthId:'0',message:'Show property records'};
  const plan=server.start(body,data);
  assert.equal(plan.route,'write');
  assert.doesNotMatch(JSON.stringify(plan.batch),/Show property records/);
  apply(data,plan);
  const first=server.commit({spreadsheetId:data.spreadsheetId,replies:[]},data);
  assert.equal(first.route,'ask');
  assert.equal(first.aiRequest.store,false);
  const next=server.ask({output:[{type:'function_call',name:'query_records',call_id:'fake',arguments:JSON.stringify({scope:'properties',monthId:'0',offset:0,search:''})}]});
  assert.equal(next.route,'ask');
  assert.match(next.aiRequest.input.at(-1).output,/Elm/);
  assert.equal(server.ask({output:[{type:'message',content:[{text:'Report ready'}]}]}).reply.assistant.text,'Report ready');
  assert.equal(session().start(body,data).reply.error.code,'REQUEST_ID_REUSED');
});
test('optional maintenance separates scheduled A2 filters and manual formatting',()=>{
  for(const mode of ['trigger','manual']){
    const server=session(maintenance),settings=server.run('Castle Settings',{},mode);
    const plan=server.run('Plan Maintenance',{...fixture(),spreadsheetId:settings.spreadsheetId},mode);
    assert.equal(plan.batch.requests.some((r:any)=>r.updateDimensionProperties?.properties?.hiddenByUser),mode==='trigger');
    assert.equal(plan.batch.requests.some((r:any)=>r.repeatCell),mode==='manual');
  }
});
test('web app accepts production or loopback webhooks and rejects credentials and insecure URLs',()=>{
  assert.equal(validateEndpoint(url),url);
  assert.ok(validateEndpoint('http://localhost:5678/webhook-test/castle-monthly-ar'));
  for(const bad of ['http://example.org/webhook/test',url+'?key=secret',url+'#private','https://token@host/webhook/app','https://example.org/workflow/test'])assert.throws(()=>validateEndpoint(bad));
});
test('browser and exported workflow exchange reads, saves and assistant requests using the same API',async t=>{
  const data=fixture();
  const requests:any[]=[];
  t.mock.method(globalThis,'fetch',async(endpoint:string,options:RequestInit)=>{
    assert.equal(endpoint,url);
    assert.equal(options.credentials,'omit');
    assert.equal(options.method,'POST');
    const request=JSON.parse((options.body as URLSearchParams).get('payload')!);
    requests.push(request);
    const server=session();
    let result=server.start(request,data);
    if(result.route==='write'){
      apply(data,result);
      result=server.commit({spreadsheetId:data.spreadsheetId,replies:[]},data);
    }
    if(result.route==='ask')result=server.ask({output:[{type:'message',content:[{text:'Sample answer'}]}]});
    return Response.json(result.reply);
  });
  const api=createApi(url),snapshot=await api.read();
  const saved=await api.save(snapshot.revision,[{kind:'setTotal',propertyId:'0:4',amountCents:14500}]);
  assert.equal(saved.months[0].properties[0].totalCents,14500);
  await assert.rejects(api.save(snapshot.revision,[{kind:'setTotal',propertyId:'0:4',amountCents:13000}]),{code:'CONFLICT'});
  assert.equal((await api.assistant({message:'Show property records',monthId:'0',history:[]})).text,'Sample answer');
  assert.equal(requests.length,4);
});
test('when a webhook save response drops, the browser requests only the receipt',async t=>{
  const data=fixture(),requests:any[]=[];
  const snapshot=session().start({action:'read'},data).reply.snapshot;
  t.mock.method(globalThis,'fetch',async(_url:string,options:RequestInit)=>{
    const body=JSON.parse((options.body as URLSearchParams).get('payload')!);
    requests.push(body);
    if(body.changes)throw new Error('Response lost');
    return Response.json({ok:true,snapshot});
  });
  const result=await createApi(url).save(snapshot.revision,[{kind:'setTotal',propertyId:'0:4',amountCents:15000}]);
  assert.equal(result.revision,snapshot.revision);
  assert.deepEqual(requests.slice(1),[{action:'status',requestId:requests[0].requestId}]);
});
