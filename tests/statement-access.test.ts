import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createApi} from '../src/api.ts';
import {statementToken} from '../src/statement-access.ts';

const endpoint='https://castle.example.org/webhook/castle-monthly-ar';
const code='a'.repeat(41)+'-_';
const token=createHash('sha256').update('Castle Monthly AR lookup v1\n'+endpoint+'\n'+code).digest('hex');
const denied={ok:false,error:{code:'STATEMENT_ACCESS_REQUIRED'}};
const success=(month:string)=>({ok:true,month,statements:[]});
const required={code:denied.error.code};

function apiFor(url=endpoint){
 const api=createApi(url);
 assert.ok('monthlyStatements' in api);
 return api;
}

function browser(t:TestContext,blocked=false){
 const config={n8nWebhookUrl:endpoint};
 const storage=new Map<string,string>();
 const calls:{url:string;payload:Record<string,unknown>;init:RequestInit}[]=[];
 const replies:unknown[]=[];
 function install(key:string,value:unknown){
  const old=Object.getOwnPropertyDescriptor(globalThis,key);
  Object.defineProperty(globalThis,key,{value,writable:true,configurable:true});
  t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else Reflect.deleteProperty(globalThis,key);});
 }
 install('window',{CASTLE_CONFIG:config});
 function store(){
  if(blocked)throw new Error('Storage disabled');
  return storage;
 }
 install('localStorage',{
  getItem:(k:string)=>store().get(k)??null,
  setItem:(k:string,v:string)=>store().set(k,v),
  removeItem:(k:string)=>store().delete(k)
 });
 install('fetch',async (url:string,init:RequestInit)=>{
  const payload=JSON.parse((init.body as URLSearchParams).get('payload')!);
  calls.push({url,payload,init});
  return Response.json(await replies.shift());
 });
 return {config,storage,calls,replies,api:apiFor()};
}

test('the first lookup requests access and malformed codes never leave the browser',async t=>{
 const {api,calls,replies,storage}=browser(t);
 replies.push(denied);
 await assert.rejects(api.monthlyStatements('2026-10'),required);
 for(const bad of ['',code.slice(1),code+'a',code.slice(1)+'!']){
  await assert.rejects(api.monthlyStatements('2026-10',bad),required);
 }
 assert.deepEqual(calls.map(c=>c.payload),[{action:'monthlyStatements',month:'2026-10'}]);
 assert.equal(storage.size,0);
});

test('the verified token is bound to one endpoint and reused for later months and reloads',async t=>{
 const {api,calls,replies,storage}=browser(t);
 assert.equal(await statementToken(endpoint,' '+code+'\n'),token);
 assert.notEqual(await statementToken(endpoint+'-other',code),token);
 replies.push(success('2026-10'),success('2026-11'),success('2027-01'));
 await api.monthlyStatements('2026-10',' '+code+'\n');
 await api.monthlyStatements('2026-11');
 await apiFor().monthlyStatements('2027-01');
 assert.deepEqual([...storage.values()],[token]);
 assert.deepEqual(calls.map(c=>c.payload),['2026-10','2026-11','2027-01'].map(month=>({
  action:'monthlyStatements',month,statementToken:token
 })));
 for(const {url,init} of calls){
  assert.equal(url,endpoint);
  assert.equal(init.method,'POST');
  assert.equal(init.redirect,'error');
  assert.equal(init.cache,'no-store');
  assert.equal(init.credentials,'omit');
  assert.ok(!String(init.body).includes(code));
 }
});

test('a denied, invalid or wrong-month reply cannot establish access',async t=>{
 const {api,calls,replies,storage}=browser(t);
 for(const response of [denied,success('2026-11'),{...success('2026-10'),statements:[{}]}]){
  replies.push(response,denied);
  await assert.rejects(api.monthlyStatements('2026-10',code));
  assert.equal(storage.size,0);
  await assert.rejects(api.monthlyStatements('2026-10'),required);
  assert.ok(!('statementToken' in calls.at(-1)!.payload));
 }
});

test('Airtable downtime preserves verified access but rejection clears both caches',async t=>{
 const {api,calls,replies,storage}=browser(t);
 replies.push(success('2026-10'),{ok:false,error:{code:'AIRTABLE_UNAVAILABLE'}},denied,denied,denied);
 await api.monthlyStatements('2026-10',code);
 await assert.rejects(api.monthlyStatements('2026-11'),{code:'AIRTABLE_UNAVAILABLE'});
 assert.deepEqual([...storage.values()],[token]);
 await assert.rejects(api.monthlyStatements('2026-11'),required);
 assert.equal(storage.size,0);
 await assert.rejects(api.monthlyStatements('2026-11'),required);
 await assert.rejects(apiFor().monthlyStatements('2026-11'),required);
 assert.deepEqual(calls.map(c=>c.payload.statementToken),[token,token,token,undefined,undefined]);
});

test('a late denial for an older token cannot erase a replacement verified during the lookup',async t=>{
 const {api,calls,replies,storage}=browser(t);
 const replacement='b'.repeat(43);
 const next=await statementToken(endpoint,replacement);
 let finish!:(reply:unknown)=>void;
 const delayed=new Promise(resolve=>{finish=resolve;});
 replies.push(success('2026-10'),delayed,success('2026-11'),success('2026-12'));
 await api.monthlyStatements('2026-10',code);
 const stale=assert.rejects(api.monthlyStatements('2026-10'),required);
 await api.monthlyStatements('2026-11',replacement);
 finish(denied);
 await stale;
 assert.deepEqual([...storage.values()],[next]);
 await api.monthlyStatements('2026-12');
 assert.deepEqual(calls.map(c=>c.payload.statementToken),[token,token,next,next]);
});

test('untrusted, test and insecure endpoints cannot solicit or receive the code or cached token',async t=>{
 const {api,calls,replies,config}=browser(t);
 replies.push(success('2026-10'));
 await api.monthlyStatements('2026-10',code);
 for(const url of ['https://other.example.org/webhook/castle-monthly-ar',endpoint+'-other',
  'https://castle.example.org/webhook-test/castle-monthly-ar','http://localhost/webhook/castle-monthly-ar']){
  if(url.includes('webhook-test')||url.startsWith('http:'))config.n8nWebhookUrl=url;
  const other=apiFor(url),prior=calls.length;
  await assert.rejects(other.monthlyStatements('2026-11',code),/configured production webhook/i);
  assert.equal(calls.length,prior);
  replies.push(denied);
  await assert.rejects(other.monthlyStatements('2026-11'),/configured production webhook/i);
  assert.deepEqual(calls.at(-1)!.payload,{action:'monthlyStatements',month:'2026-11'});
 }
 config.n8nWebhookUrl='';
 replies.push(denied);
 await assert.rejects(api.monthlyStatements('2026-11'),/configured production webhook/i);
 assert.ok(!('statementToken' in calls.at(-1)!.payload));
});

test('verified lookup access never accompanies ledger reads, saves or assistant calls',async t=>{
 const {api,calls,replies}=browser(t);
 const ledger={ok:true,snapshot:{revision:'demo',months:[]}};
 replies.push(success('2026-10'),ledger,ledger,{ok:true,assistant:{text:'OK'}});
 await api.monthlyStatements('2026-10',code);
 await api.read();
 await api.save('demo',[]);
 await api.assistant({message:'Summary',monthId:'42',history:[]});
 assert.equal(calls.length,4);
 for(const {url,init,payload} of calls.slice(1)){
  assert.equal(url,endpoint);
  assert.ok(!('statementToken' in payload));
  assert.ok(!String(init.body).includes(token)&&!String(init.body).includes(code));
 }
});

test('when browser storage is blocked, verified access lasts only for the active page',async t=>{
 const {api,calls,replies}=browser(t,true);
 replies.push(success('2026-10'),success('2026-11'),denied,denied);
 await api.monthlyStatements('2026-10',code);
 await api.monthlyStatements('2026-11');
 await assert.rejects(apiFor().monthlyStatements('2026-11'),required);
 await assert.rejects(api.monthlyStatements('2026-11'),required);
 assert.deepEqual(calls.map(c=>c.payload.statementToken),[token,token,undefined,token]);
});
