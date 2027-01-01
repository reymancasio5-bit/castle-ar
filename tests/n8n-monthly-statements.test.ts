import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import { workflows } from '../n8n/build.mjs';

const flow=workflows()['castle-monthly-ar.json'];
const node=(name:string)=>flow.nodes.find((n:any)=>n.name===name);
const output=(source:string,index=0)=>flow.connections[source].main[index].map((n:any)=>n.node);
const token='a'.repeat(64);
const verifier=createHash('sha256').update(token).digest('hex');
function code(name:string,items:any[],settings?:any,configured=true){
  const source=node(name).parameters.jsCode.replace('__CASTLE_STATEMENT_VERIFIER__',configured?verifier:'');
  const context={
    TextEncoder,
    $input:{first:()=>({json:items[0]}),all:()=>items.map(json=>({json}))},
    $:(label:string)=>{assert.equal(label,'Castle Settings');return {first:()=>({json:settings})};}
  };
  const result=vm.runInNewContext('(function(){\n'+source+'\n})()',context);
  assert.equal(result.length,1);
  return JSON.parse(JSON.stringify(result[0].json));
}
const start=(month:any,extra={})=>code('Castle Settings',[{body:{payload:JSON.stringify({action:'monthlyStatements',month,statementToken:token,...extra})}}]);
const collect=(pages:any[])=>code('Prepare Monthly Statements',pages,start('2026-10')).reply;
const page=(records:any[],offset?:string)=>({statusCode:200,body:{records,...(offset?{offset}:{})}});
const listing='Listing Internal Name (from Listing Name)';
const owner='Owner Preferred Name (from Owner Name)';
const record=(id:string,fields:any={})=>({id,fields:{[listing]:['Elm'],...fields}});

test('only the configured statement token can reach Airtable and is stripped before routing',()=>{
  const body={action:'monthlyStatements',month:'2026-10',statementToken:token};
  assert.ok(node('Castle Settings').parameters.jsCode.includes('__CASTLE_STATEMENT_VERIFIER__'));
  for(const statementToken of [undefined,null,1,[],[token],{},'',token+' ',token.toUpperCase(),'b'.repeat(64),verifier]){
    const result=start(body.month,{statementToken});
    assert.equal(result.route,'respond');
    assert.equal(result.reply.error.code,'STATEMENT_ACCESS_REQUIRED');
    assert.equal(result.reply.statements,undefined);
    assert.equal(result.statementUrl,undefined);
  }
  assert.equal(code('Castle Settings',[{body}],undefined,false).reply.error.code,'STATEMENT_ACCESS_REQUIRED');
  const result=code('Castle Settings',[{body}]);
  assert.deepEqual(result.request,{action:body.action,month:body.month});
  assert.ok(!JSON.stringify(result).includes(token)&&!JSON.stringify(result).includes(verifier));
  assert.equal(code('Castle Settings',[{body:{requestId:'save0001',statementToken:token}}]).reply.error.code,'BAD_REQUEST');
  assert.equal(code('Castle Settings',[{body:{action:'read'}}]).route,'read');
});

test('the selected month uses an isolated, read-only Airtable route with fixed fields and an exact period',()=>{
  const request=start('2026-10');
  assert.equal(request.route,'statements');
  const route=node('Route').parameters;
  const idx=vm.runInNewContext(route.output.slice(3,-2),{$json:request});
  assert.ok(idx>=0 && idx<route.numberOutputs);
  assert.deepEqual(output('Route',idx),['Read Monthly Statements']);
  assert.deepEqual(output('Read Monthly Statements'),['Prepare Monthly Statements']);
  assert.deepEqual(output('Prepare Monthly Statements'),['Reply To App']);
  const http=node('Read Monthly Statements');
  assert.equal(http.parameters.method,'GET');
  assert.equal(http.parameters.nodeCredentialType,'airtableTokenApi');
  assert.equal(http.parameters.options.redirect.redirect.followRedirects,false);
  assert.equal(http.parameters.options.response.response.fullResponse,true);
  assert.equal(http.credentials,undefined);
  for(const [key,display] of [['2026-10','October 2026'],['2027-01','January 2027'],['2025-12','December 2025']]){
    const settings=start(key);
    const url=new URL(vm.runInNewContext(http.parameters.url.slice(3,-2),{$json:settings}));
    assert.equal(url.origin+url.pathname,'https://api.airtable.com/v0/app0LLFblXol4l0vL/tblvjsIg5osOzmUkI');
    assert.equal(url.searchParams.get('filterByFormula'),'({Billing Month}&"")="'+display+'"');
    assert.equal(url.searchParams.get('pageSize'),'100');
    assert.deepEqual(url.searchParams.getAll('fields[]'),[listing,owner,'Pay to Castle','Pay to Landlord','Payment Status','Payment Date']);
    assert.equal(url.searchParams.has('offset'),false);
  }
});

test('invalid months and browser overrides cannot reach Airtable',()=>{
  for(const month of [undefined,null,202610,['2026-10'],'2026-1','2026-00','2026-13','2026-10\n','October 2026','2026-10" OR 1']){
    assert.equal(start(month).reply.error.code,'BAD_REQUEST');
  }
  for(const extra of [{table:'tblOther'},{filterByFormula:'TRUE()'},{requestId:'other123'},{operation:'assistant'},{offset:'other'}]){
    assert.equal(start('2026-10',extra).reply.error.code,'BAD_REQUEST');
  }
});

test('pagination keeps the same query, encodes opaque offsets and stops at the final page',()=>{
  const params=node('Read Monthly Statements').parameters;
  const config=start('2026-10');
  const first=vm.runInNewContext(params.url.slice(3,-2),{$json:config});
  const pagination=params.options.pagination.pagination;
  assert.equal(pagination.paginationMode,'responseContainsNextURL');
  assert.equal(pagination.paginationCompleteWhen,'other');
  const evalPage=(expression:string,offset?:string,statusCode=200)=>vm.runInNewContext(expression.slice(3,-2),{
    $pageCount:offset?1:0,$response:{body:{offset},statusCode},$json:config,$:()=>({first:()=>({json:config})})
  });
  const offset='itr/rec +&fields[]=private';
  assert.equal(vm.runInNewContext(pagination.nextURL.slice(3,-2),{$response:undefined,$:()=>({first:()=>({json:config})})}),first);
  assert.equal(evalPage(pagination.nextURL),first);
  assert.equal(evalPage(pagination.nextURL,offset),first+'&offset='+encodeURIComponent(offset));
  assert.equal(evalPage(pagination.completeExpression,offset),false);
  assert.equal(evalPage(pagination.completeExpression),true);
  assert.equal(evalPage(pagination.completeExpression,offset,429),true);
});

test('a payment appearing on a third page remains a separate candidate',()=>{
  const records=Array.from({length:201},(_,i)=>record('rec'+i,{'Pay to Castle':i%200===0?20.1:15}));
  const result=collect([page(records.slice(0,100),'itr/a'),page(records.slice(100,200),'itr/b'),page(records.slice(200))]);
  assert.equal(result.statements.length,201);
  assert.deepEqual(result.statements.filter((s:any)=>s.payToCastleCents===2010).map((s:any)=>s.id),['rec0','rec200']);
});

test('joins all result pages without private fields, keeping signs, statuses, missing dates and exact cents',()=>{
  const a=record('recA',{[owner]:['A. Landlord'],'Pay to Castle':32.55,'Pay to Landlord':-17.29,
    'Payment Status':'Paid','Payment Date':'2026-11-02','Email':'private','Bank Deposit Account':['private']});
  const b=record('recB',{[listing]:'Oak','Pay to Castle':0.29});
  const c=record('recC',{[listing]:['Elm','Oak']});
  const d=record('recD',{[owner]:['Alice','Bob']});
  const e=record('recE',{[listing]:[]});
  const result=collect([page([a,c],'itr/recA'),page([b,d,e])]);
  assert.deepEqual(result,{ok:true,month:'2026-10',statements:[
    {id:'recA',property:'Elm',owner:'A. Landlord',payToCastleCents:3255,payToLandlordCents:-1729,paymentStatus:'Paid',paymentDate:'2026-11-02'},
    {id:'recB',property:'Oak',owner:'',payToCastleCents:29,payToLandlordCents:0,paymentStatus:'',paymentDate:''}
  ]});
  assert.deepEqual(collect([page([])]),{ok:true,month:'2026-10',statements:[]});
});

test('incomplete or inconsistent responses never return a partial match set or raw provider errors',()=>{
  const a=record('recA');
  for(const pages of [[],[{error:'private'}],[{statusCode:403,body:{error:'private'}}],
    [page([a],'more')],[page([a],'more'),{statusCode:429,body:{error:'private'}}],
    [page([a]),page([])],[page([a],'more'),page([a])],[page([record('recA',{'Pay to Castle':1.005})])],
    [page([record('recA',{'Pay to Castle':'private'})])],[page([record('recA',{'Pay to Castle':Number.MAX_SAFE_INTEGER})])]]){
    const result=collect(pages);
    assert.equal(result.ok,false);
    assert.equal(result.error.code,'AIRTABLE_UNAVAILABLE');
    assert.equal(result.statements,undefined);
    assert.doesNotMatch(JSON.stringify(result),/private|recA/);
  }
});
