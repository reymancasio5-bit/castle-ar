import test from 'node:test';
import assert from 'node:assert/strict';
import {createApi} from '../src/api.ts';
import {matchStatement,type BankDeposit} from '../src/bank-statement.ts';
import {checkingSource} from '../src/checking-source.ts';
import {prepareBankSheet} from '../src/bank-ai.ts';
import {mapMonthlyDeposits,readStatementReply,sameStatements,type MonthlyStatement} from '../src/monthly-statements.ts';
import {matchOwnerDeposits} from '../src/owners.ts';
import type {Month,PropertyOwner,Snapshot} from '../src/types.ts';

const source:BankDeposit={kind:'owner',account:'2222',accountIdentity:'12342222',currency:'USD',source:'report.xlsx',date:'2026-11-04',reference:'AB123',amountCents:12345,ownerName:'Morgan Kim'};
function statement(property='USMyr 111 Park St',amount=12345,owner='Kim Morgan'):MonthlyStatement{
 return {id:'id'+property,property,owner,payToCastleCents:amount,payToLandlordCents:0,paymentStatus:'Paid',paymentDate:'2026-11-04'};
}
const one=statement(),two=statement('USMyr 222 Coast Dr',2000);
const saved:PropertyOwner={id:'known',name:'M. Kim',bankName:'Morgan Kim',email:'',notes:'',active:true,propertyNames:[one.property]};
function current(rows=[one,two],owners:PropertyOwner[]=[]):Snapshot{
 return {revision:'r',updatedAt:'',spreadsheetUrl:'',owners,ownerTransfers:[],bankReceipts:[],months:[{id:'42',label:'October 2026',month:'2026-10',
  properties:rows.map((r,i)=>({id:'p'+i,name:r.property,totalCents:r.payToCastleCents,manager:'',payments:[]}))}]};
}
function review(deposits=[source],records=[one,two],s=current()){
 const m=s.months[0],mapped=mapMonthlyDeposits(deposits,m,s,records);
 return matchOwnerDeposits(mapped,m,s.owners!,s.ownerTransfers!,s.months,s.bankReceipts);
}
test('webhook sends only the selected calendar month and validates a complete month-specific reply',async t=>{
 const fetch=globalThis.fetch;
 t.after(()=>{globalThis.fetch=fetch;});
 let calls=0;
 globalThis.fetch=async(_input,init)=>{
  calls++;
  assert.deepEqual(JSON.parse((init!.body as URLSearchParams).get('payload')!),{action:'monthlyStatements',month:'2026-10'});
  return Response.json({ok:true,month:'2026-10',statements:[one,two]});
 };
 const api=createApi('https://example.org/webhook/bank');
 assert.ok('monthlyStatements' in api);
 assert.deepEqual(await api.monthlyStatements('2026-10'),[one,two]);
 await assert.rejects(api.monthlyStatements('October'));
 assert.equal(calls,1);
 for(const response of [{month:'2025-10',statements:[one]},{statements:[one,one]},{statements:[{...one,payToCastleCents:5.25}]},{statements:[one,null]},{ok:false}]){
  assert.throws(()=>readStatementReply({ok:true,month:'2026-10',...response},'2026-10'));
 }
 assert.equal(sameStatements([one,two],[two,one]),true);
 assert.equal(sameStatements([one],[{...one,paymentStatus:''}]),false);
});

test('the period and property are checked even if the bank posted a month later, and manual rows are preserved',()=>{
 const r=review()[0];
 assert.equal(r.target?.monthId,'42');
 assert.equal(r.suggestion?.create,true);
 assert.deepEqual(r.allocations,[{propertyId:'p0',amountCents:12345}]);
 const s=current();
 s.months[0].properties[0].payments.push({id:'old',type:'Owner',amountCents:12345,payoutDate:'',bundleCents:null,bankDate:'',bankCents:null,verifiedByDaisy:false});
 assert.equal(review([source],[one],s)[0].recordedPaymentId,'old');
 s.months.push({...s.months[0],month:'2026-09',id:'41'});
 assert.match(review([{...source,serviceMonth:'2026-09'}],[one],s)[0].status,/2026-09/);
});

test('the sender must corroborate a unique amount, and each selected statement is reserved once',()=>{
 const weak={...source,ownerName:'Another Name',reference:'OTHER'};
 const candidate=review([weak])[0];
 assert.equal(candidate.deposit.possibleStatements?.[0].id,one.id);
 assert.equal(candidate.allocations.length,0);
 assert.equal(candidate.suggestion,undefined);
 const [strong,other]=review([source,weak]);
 assert.equal(strong.allocations.length,1);
 assert.equal(other.deposit.possibleStatements,undefined);
 const conflict=review([source,{...source,reference:'OTHER'}]);
 assert.ok(conflict.every(r=>!r.allocations.length&&r.status.includes('Several deposits')));
 const identical=review([source,{...source,source:'copy.pdf'}]);
 assert.deepEqual(identical.map(r=>r.allocations.length),[1,0]);
 for(const [sender,name] of [['Park','Park'],['Realty LLC','North Realty LLC'],['Quebec Inc','1234 Quebec Inc']]){
  assert.equal(review([{...source,ownerName:sender}],[{...one,owner:name}])[0].allocations.length,0);
 }
});

test('explicit addresses and currencies cannot cross cities, units, periods, or the landlord side',()=>{
 const r=statement('Tor 123 Example Dr');
 for(const [property,amount,currency] of [['Mtl 123 Example Dr',12345,'CAD'],['Tor 123 Example Dr',12345,'USD'],['Tor 123 Example Dr',1000,'CAD']] as const){
  const d={...source,currency,amountCents:amount,propertyReference:property,serviceMonth:'2026-10',statementTarget:{property,month:'October 2026'}};
  assert.equal(review([d],[r],current([r]))[0].allocations.length,0);
 }
 for(const propertyReference of ['111 Park Ave','111 Park Street Unit B','111 Park St North Wing','111 Park St Suite 3']){
  assert.equal(review([{...source,propertyReference}])[0].allocations.length,0);
 }
 assert.equal(review([{...source,propertyReference:'111 Park'}])[0].allocations.length,1);
 assert.equal(review([source],[{...one,payToCastleCents:0,payToLandlordCents:12345}])[0].allocations.length,0);
 assert.equal(review([source],[one,{...one,id:'other'}])[0].allocations.length,0);
 assert.equal(review([source],[one],current([one,{...one,id:'other'}]))[0].allocations.length,0);
 assert.equal(review([source],[one],current([one],[{...saved,active:false}]))[0].allocations.length,0);
 assert.equal(review([{...source,reference:''}])[0].allocations.length,0);
});

test('a bank memo cannot override a conflicting city even when one directory omits the tag',()=>{
 const tor=statement('Tor 123 Example Dr'),bare=statement('123 Example Dr');
 const deposit:BankDeposit={...source,currency:'CAD',propertyReference:'Mtl 123 Example Dr'};
 for(const [record,property] of [[tor,tor],[tor,bare],[bare,tor]]){
  const result=review([deposit],[record],current([property]))[0];
  assert.equal(result.allocations.length,0);
 }
 for(const propertyReference of ['Tor 123 Example','123 Example Dr']){
  assert.equal(review([{...deposit,propertyReference}],[tor],current([tor]))[0].allocations.length,1);
 }
 const explicit={...deposit,statementTarget:{property:'Montréal 123 Example Dr',month:'October 2026'},propertyReference:'Montréal 123 Example Dr',serviceMonth:'2026-10'};
 assert.equal(review([explicit],[bare],current([tor]))[0].allocations.length,0);
 const numbered={...source,sourceDescription:'Zelle From Morgan Kim',description:'USNash 111 Oct'};
 assert.equal(review([numbered])[0].allocations.length,0);
 const usd=statement('1120 Pit Crew Drive');
 assert.equal(review([{...source,currency:'CAD'}],[usd],current([usd]))[0].allocations.length,0);
});

test('offline and empty monthly lookups keep conflicting bank evidence out of local matches',()=>{
 const tor=statement('Tor 123 Example Dr'),usd=statement('USMyr 222 Coast Rd',2000);
 const s=current([tor,usd],[{...saved,propertyNames:[tor.property,usd.property]}]);
 const month=s.months[0],cad:BankDeposit={...source,currency:'CAD'};
 for(const records of [undefined,[]]){
  const local=(deposit:BankDeposit)=>matchOwnerDeposits(mapMonthlyDeposits([deposit],month,s,records),month,s.owners!,[])[0];
  for(const propertyReference of ['Mtl 123 Example Dr','Montréal 123 Example','123 Example St','123 Example Drive Unit 2']){
   assert.deepEqual(local({...cad,propertyReference}).allocations,[],propertyReference);
  }
  for(const propertyReference of ['123 Example','Toronto 123 Example Drive','123 Example Dr']){
   assert.deepEqual(local({...cad,propertyReference}).allocations,[{propertyId:'p0',amountCents:12345}]);
  }
  assert.deepEqual(local({...source,propertyReference:tor.property}).allocations,[]);
  const explicit=local({...source,propertyReference:tor.property,serviceMonth:'2026-10',statementTarget:{month:month.label,property:tor.property}});
  assert.deepEqual(explicit.allocations,[]);
  assert.equal(explicit.suggestion,undefined);
  assert.deepEqual(local(source).allocations,[]);
  assert.deepEqual(local({...cad,amountCents:14345}).allocations,[]);
  assert.deepEqual(local({...source,amountCents:2000}).allocations,[{propertyId:'p1',amountCents:2000}]);
  assert.deepEqual(local({...cad,sourceDescription:'Zelle From Morgan Kim',description:'Mtl 123 Oct'}).allocations,[]);
 }
});

test('local splits require agreement with the listed houses, cities and individual shares',()=>{
 const s=current([one,two],[{...saved,propertyNames:[one.property,two.property]}]);
 const local=(description:string)=>matchOwnerDeposits([{
  ...source,amountCents:14345,sourceDescription:'Zelle From Morgan Kim',description,
 }],s.months[0],s.owners!,[])[0].allocations;
 assert.deepEqual(local('USMyr 111 Oct $123.45 222 Oct $20.00'),[
  {propertyId:'p0',amountCents:12345},{propertyId:'p1',amountCents:2000},
 ]);
 for(const memo of ['USNash 111 Oct 222 Oct','111 Oct $20.00 222 Oct $123.45','111 Oct 333 Oct','111 Oct']){
  assert.deepEqual(local(memo),[],memo);
 }
});

test('a multi-address memo must agree down to each cent, including when a house number resembles a year',()=>{
 const a=statement('USMyr 2008 Bay Dr',4000),b=statement('USMyr 1500 Bay Dr',6000);
 const deposit={...source,amountCents:10000,sourceDescription:'Zelle From Morgan Kim on 11/04 Ref # AB123'};
 function rows(description:string){
  return review([{...deposit,description}],[a,b],current([a,b]))[0];
 }
 assert.deepEqual(rows('2008 Oct 2026 $ 40.00 1500 Oct $ 60.00').allocations.map(a=>a.amountCents),[4000,6000]);
 for(const memo of ['2008 Oct $60.00 1500 Oct $40.00','2008 Oct $40.00 1500 Oct','555 Oct','2008 and 1599']){
  assert.equal(rows(memo).allocations.length,0,memo);
 }
});

test('equal-total subsets and prior or partially allocated receipts never silently select an owner split',()=>{
 const a=statement('USMyr 333 Bay St',10345);
 assert.equal(review([source],[one,two,a],current([one,two,a]))[0].allocations.length,0);
 const s=current([one],[saved]);
 s.ownerTransfers=[{...source,ownerId:saved.id,id:'old',ownerName:saved.name,bankName:'Morgan Kim',monthId:'42',allocations:[{propertyName:one.property,amountCents:3000}]}];
 const partial=review([source],[{...one,payToCastleCents:9345}],s)[0];
 assert.equal(partial.allocations.length,0);
 assert.equal(partial.remainingCents,9345);
});

test('automatic platform selection is scoped by month, while alternatives remain available for manual review',()=>{
 const build=(id:string):Month=>({id,label:id,month:id,properties:[{...current().months[0].properties[0],id:'p'+id,
  payments:[{id:'payment'+id,type:'Airbnb',bankDetails:'Checking 2222 (USD)',amountCents:12345,bundleCents:12345,payoutDate:'2026-10-31',bankCents:null,bankDate:'',verifiedByDaisy:false}]}]});
 const a=build('2026-10'),b=build('2025-10');
 const platform={...source,kind:undefined,platform:'Airbnb' as const};
 const result=matchStatement([platform],a,{months:[b,a],selectedMonthOnly:true});
 assert.equal(result.changes[0].paymentId,'payment2026-10');
 assert.equal(result.rows[0].selectablePayments.length,2);
 const empty=matchStatement([platform],{...a,properties:[]},{months:[b],selectedMonthOnly:true});
 assert.equal(empty.changes.length,0);
 assert.match(empty.rows[0].status,/Choose/);
});

test('unlabelled exports can share a confirmed checking source but not an ambiguous account or generic file',async()=>{
 const name='US bank transaction 10-19.xlsx',description='ZELLE FROM ALEX KIM ON 10/19 REF # ABC123';
 const sheet={name:'Checking (7)',rows:[['DATE','DESCRIPTION','AMOUNT','CHECK #','STATUS'],['2026-10-19',description,123.45,'','Posted']].map(row=>row.map(value=>({value})))};
 const draft=await prepareBankSheet(sheet,name,current().months[0]);
 const proof={...source,sourceDescription:description};
 const batch=checkingSource([draft],[proof]);
 assert.equal(batch?.account,'2222');
 assert.equal(batch?.remembered,false);
 assert.equal(checkingSource([draft],[]),undefined);
 assert.equal(checkingSource([{...draft,source:'other.xlsx'}],[proof]),undefined);
 assert.equal(checkingSource([draft],[proof,{...proof,accountIdentity:'33332222'}]),undefined);
 const s=current();
 s.ownerTransfers=[{...source,source:name,sheet:sheet.name,description,id:'prior',ownerName:'Alex Kim',ownerId:'1',bankName:'Alex Kim',monthId:'42',allocations:[]}];
 assert.equal(checkingSource([draft],[],s)?.remembered,true);
});
