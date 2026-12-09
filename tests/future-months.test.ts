import test from 'node:test';
import assert from 'node:assert/strict';
import {matchStatement} from '../src/bank-statement.ts';
import {listingSuggestions} from '../src/listings.ts';
import {createApi} from '../src/api.ts';
import type {Month,Snapshot} from '../src/types.ts';

const month=(key:string,managerId=''):Month=>({id:key,month:key,label:key,properties:[{id:key+':p',name:'House',manager:'',managerId,totalCents:10000,payments:[{id:key+':pay',type:'Airbnb',amountCents:10000,bundleCents:10000,payoutDate:'',bankDetails:'Checking 0123 CAD',bankDate:'',bankCents:null,verifiedByDaisy:false}]}]});
const snapshot=(months:Month[]):Snapshot=>({revision:'r',updatedAt:'',spreadsheetUrl:'',months,managers:[{id:'old',name:'Old Manager',active:true,email:'',notes:''},{id:'new',name:'New Manager',active:true,email:'',notes:''}]});
const deposit={account:'0123',accountIdentity:'10000123',currency:'CAD' as const,date:'2027-01-05',source:'bank.csv',reference:'receipt',amountCents:10000};

test('repeated properties in different years remain separate selectable bank matches',()=>{
 for(const year of [2026,2027,2030,2099,2100]){
  const months=[month(`${year}-12`),month(`${year+1}-01`)];
  const review=matchStatement([deposit],months[0],{months});
  assert.equal(review.rows[0].selectablePayments.length,2);
  assert.equal(review.changes.length,0,'ambiguous months require a choice');
  assert.equal(review.rows[0].candidates.length,2);
  assert.ok(review.rows[0].candidates.some(c=>c.label.includes(`${year+1}-01`)));
  const selected=matchStatement([deposit],months[0],{months,selections:{[review.rows[0].selectionKey]:JSON.stringify([months[1].properties[0].payments[0].id])}});
  assert.equal(selected.changes[0].paymentId,months[1].properties[0].payments[0].id);
 }
});
test('manager suggestions use the latest assigned month regardless of tab order or later blank rows',()=>{
 const s=snapshot([month('2026-10','old'),month('2027-01'),month('2026-12','new')]);
 assert.equal(listingSuggestions(s)[0].manager,'New Manager');
 s.listings=[{id:'house',name:'House',managerId:''}];
 assert.equal(listingSuggestions(s)[0].manager,'New Manager');
 s.listings[0].managerId='old';
 assert.equal(listingSuggestions(s)[0].manager,'Old Manager');
});
test('a temporary status timeout resumes polling the same save without posting it again',async()=>{
 let posts=0,gets=0,cleanups=0;const ids=new Set<string>();
 const api=createApi('https://script.google.com/macros/s/A/exec',{post:()=>{posts++;return()=>{cleanups++;};},pause:async()=>{},get:async params=>{
  ids.add(params.requestId);if(++gets===1)throw Object.assign(new Error('Slow response'),{code:'TRANSPORT_TIMEOUT'});
  return {ok:true,snapshot:snapshot([])};
 }});
 assert.equal((await api.save('r',[])).revision,'r');assert.equal(posts,1);assert.equal(ids.size,1);assert.equal(cleanups,1);
});

test('prolonged network failure remains unconfirmed and never replays the write',async()=>{
 let posts=0,cleanups=0;
 const api=createApi('https://script.google.com/macros/s/A/exec',{post:()=>{posts++;return()=>{cleanups++;};},pause:async()=>{},get:async()=>{throw Object.assign(new Error('Offline'),{code:'TRANSPORT_NETWORK'});}});
 await assert.rejects(api.save('r',[]),/not confirmed.*may have completed/);
 assert.equal(posts,1);assert.equal(cleanups,1);
});

test('a receipt allocated in one month cannot pay the same property again in a later year',()=>{
 const months=[month('2026-12'),month('2027-01')];
 const receipt={...deposit,platform:'Airbnb' as const,allocations:[{monthId:months[0].id,propertyName:'House',bundleOnly:false,paymentIndex:0,amountCents:10000}]};
 const result=matchStatement([deposit],months[1],{months,receipts:[receipt]});
 assert.equal(result.changes.length,0);assert.match(result.rows[0].status,/fully allocated/);
});
