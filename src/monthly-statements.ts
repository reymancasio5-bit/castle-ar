import type {BankDeposit} from './bank-statement.ts';
import type {Month,Snapshot} from './types.ts';
import {balance} from './domain.ts';
import {sameBankReference,validSourceAccount} from './bank-account.ts';
import {ownerBankNames,ownerKey,statementAddress,statementArea,sameStatementProperty} from './statement-target.ts';
import {exactOwnerSplit} from './owner-split.ts';

export interface MonthlyStatement {
 id:string;
 property:string;
 owner:string;
 payToCastleCents:number;
 payToLandlordCents:number;
 paymentStatus:string;
 paymentDate:string;
}
export type ReadMonthlyStatements=(month:string)=>Promise<MonthlyStatement[]>;
export const isMonth=(value:string)=>/^(?:19|20|21)\d\d-(?:0[1-9]|1[0-2])$/.test(value);

export function readStatementReply(reply:unknown,month:string):MonthlyStatement[]{
 const data=reply as {ok?:boolean;month?:string;statements?:MonthlyStatement[]}|null;
 const ids=new Set<string>();
 if(!data?.ok||data.month!==month||!Array.isArray(data.statements)||
    !data.statements.every(r=>{
     if(!r||typeof r.id!=='string'||!r.id||ids.has(r.id)||typeof r.property!=='string'||!r.property.trim()||
        typeof r.owner!=='string'||typeof r.paymentStatus!=='string'||typeof r.paymentDate!=='string'||
        ![r.payToCastleCents,r.payToLandlordCents].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=999999999999))return false;
     ids.add(r.id);return true;
    }))throw new Error('The selected month could not be verified in Airtable.');
 return data.statements;
}

const tokens=(name:string)=>ownerKey(name.normalize('NFKC')).replace(/[.,]/g,' ').replace(/\s+/g,' ').trim();
function sameName(sender:string,preferred:string){
 const key=tokens(sender);
 if(!key||/^(?:cleaning|unknown|autodeposit|owner|n\/a)$/.test(key))return false;
 // Treat a parenthesized alternate full name separately. Never match one shared surname.
 const names=preferred.normalize('NFKC').split(/[()\/]/).map(tokens).filter(Boolean);
 return names.some(name=>{
  const parts=name.split(' '),bank=key.split(' ');
  if(parts.length<2||bank.length<2)return false;
  if(key===name)return true;
  if(/\d|\b(?:inc|limited|ltd|llc|corp|corporation|group|company|holdings|realty)\b/.test(key+' '+name))return false;
  return (parts.length===2&&bank.length===2&&parts[1]===bank[0]&&parts[0]===bank[1])||
   (parts.length>bank.length&&name.endsWith(' '+key))||
   (parts.at(-1)===bank.at(-1)&&parts.slice(0,-1).join('')===bank.slice(0,-1).join(''));
 });
}

function currencyFor(property:string){
 const area=statementArea(property.replace(/^([a-z]+)(?=\d)/i,'$1 '));
 if(area==='usmyr'||area==='usnash'||/^(?:USMyr|USNash)\b/i.test(property)||/^\d+ Pit Crew Dr(?:ive)?\b/i.test(property))return 'USD';
 if(area)return 'CAD';
}

// An abbreviated bank memo may omit the final street type, never the unit.
function street(value:string){
 return statementAddress(value).replace(/\bspeed way\b/g,'speedway').replace(/(\d)([a-z]{2,})/g,'$1 $2');
}
function memoMatches(hint:string,record:MonthlyStatement,sender:string){
 const text=street(hint),address=street(record.property);
 const type=/ (?:st|dr|ave|rd|ct|ln|blvd)$/;
 if(!/^\d+\w*\s+\S+/.test(text))return false;
 if(text===address||text===address.replace(type,'')||text.replace(type,'')===address)return true;
 // Some payers append a nickname and their surname. Preserve unit/direction words.
 const tail=text.slice(address.length+1).split(' ');
 return type.test(address)&&text.startsWith(address+' ')&&tail.length===2&&
  !/\b(?:north|south|east|west|unit|room|floor|upper|lower|wing|building)\b/.test(tail.join(' '))&&
  sameName(sender,record.owner)&&tail[1]===tokens(record.owner).split(' ').at(-1)&&/^[a-z]{2,}$/.test(tail[0]);
}

function memoNumbers(memo:string){
 const cleaned=memo.replace(/\b\d{1,2}\/(?:\d{1,2}\/)?20\d{2}\b/g,' ')
  .replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[.\s]+20\d\d\b/gi,' ');
 const houses:string[]=[],shares=new Map<string,number>(),areas=new Map<string,Set<string>>();
 for(const token of cleaned.matchAll(/\$\s*([\d,]+(?:\.\d{1,2})?)|\b(?:[A-Za-zÀ-ÿ]+\s+)?(\d{3,6})\b/g)){
  if(token[2]){
   houses.push(token[2]);
   const area=statementArea(token[0]);
   if(area)areas.set(token[2],(areas.get(token[2])??new Set<string>()).add(area));
  }
  else if(houses.length)shares.set(houses.at(-1)!,Math.round(Number(token[1].replace(/,/g,''))*100));
 }
 return {houses:[...new Set(houses)],shares,areas};
}

function byKey<T>(rows:T[],key:(row:T)=>string){
 const groups=new Map<string,T[]>();
 for(const row of rows){
  const name=key(row),group=groups.get(name)??[];
  group.push(row);groups.set(name,group);
 }
 return groups;
}

// A date on a bank entry is its posting date. Only the selected AR period
// determines which statement table is used. Never search neighbouring months.
export function mapMonthlyDeposits(deposits:BankDeposit[],month:Month,snapshot:Snapshot,statements?:MonthlyStatement[],confirmed:ReadonlySet<BankDeposit>=new Set()){
 const owners=snapshot.owners??[];
 const ledger=byKey(month.properties.filter(p=>!p.bundleOnly),p=>statementAddress(p.name));
 const records=byKey(statements??[],r=>statementAddress(r.property));
 const incoming=(statements??[]).filter(r=>r.payToCastleCents>0);
 // Whole portfolios may be paid by a company whose name is absent from
 // Airtable. Prepare a suggestion for confirmation, never a global subset search.
 const totals=byKey([...byKey(incoming.filter(r=>r.owner),r=>ownerKey(r.owner)).values()].filter(group=>group.length>1),
  group=>String(group.reduce((sum,r)=>sum+r.payToCastleCents,0)));
 const issues=(d:BankDeposit,issue:string,property=d.propertyReference??''):BankDeposit=>({
  ...d,statementTarget:{property,month:month.label,issue}
 });
 const plans=deposits.map((d):BankDeposit=>{
  if(d.kind!=='owner')return d;
  if(d.serviceMonth&&d.serviceMonth!==month.month){
   return issues(d,'The bank file names '+d.serviceMonth+'. Review this payment in its reporting month.');
  }
  if(d.statementTarget?.issue||!statements?.length||!d.reference||!d.currency||!validSourceAccount(d.account,d.accountIdentity))return d;
  const prior=snapshot.ownerTransfers?.find(t=>sameBankReference(t,d));
  if(prior)return prior.allocations.reduce((sum,a)=>sum+a.amountCents,0)===prior.amountCents
   ?d:issues(d,'Review the previous receipt before assigning any remaining credit.');
  const sender=d.ownerName?.trim()??'';
  if(!sender)return d;
  const known=owners.filter(o=>ownerBankNames(o.bankName).some(n=>ownerKey(n)===ownerKey(sender))||ownerKey(o.name)===ownerKey(sender));
  if(known.length>1||known.some(o=>!o.active))return issues(d,'Verify the owner profile for this sender.');
  const assigned=known[0]?.propertyNames??[];
  const compatible=incoming.filter(r=>!currencyFor(r.property)||currencyFor(r.property)===d.currency);
  const forSender=compatible.filter(r=>assigned.some(name=>sameStatementProperty(name,r.property))||sameName(sender,r.owner));
  let candidates=forSender;
  let basis='Owner and exact statement balance';
  let verifySender=false;
  if(d.propertyReference){
   const matches=compatible.filter(r=>d.statementTarget?sameStatementProperty(d.propertyReference!,r.property):memoMatches(d.propertyReference!,r,sender));
   if(matches.length!==1)return issues(d,'Check the street address and unit against the selected monthly statements.');
   if(known.length&&!forSender.includes(matches[0]))return issues(d,'The sender and address identify different properties. Review the owner assignment.');
   candidates=matches;
   basis=d.statementTarget?'File property, month and exact statement balance':'Street address and exact statement balance';
  }else if(d.description&&/^zelle from\b/i.test(d.sourceDescription??'')){
   // Some memos name two or more listings and a single total. Restrict a
   // number-only hint to one owner and one unique listing per house number.
   const {houses:numbers,shares,areas}=memoNumbers(d.description);
   if(numbers.length){
    const groups=byKey(compatible.filter(r=>r.owner),r=>ownerKey(r.owner));
    const sets=[...groups.values()].map(group=>numbers.map(n=>group.filter(r=>statementAddress(r.property).startsWith(n+' '))))
     .filter(set=>set.every(matches=>matches.length===1)).map(set=>set.flat())
     .filter(set=>set.reduce((sum,r)=>sum+r.payToCastleCents,0)===d.amountCents);
    if(sets.length!==1)return issues(d,'The listed properties do not have one exact statement total.');
    candidates=sets[0];
    if(candidates.some((r,i)=>{
     const tags=areas.get(numbers[i]);
     return tags&&(tags.size!==1||!tags.has(statementArea(r.property)??''));
    }))return issues(d,'Check the city and property numbers in the bank memo.');
    if(shares.size&&(shares.size!==numbers.length||candidates.some((r,i)=>r.payToCastleCents!==shares.get(numbers[i]))))
     return issues(d,'Check the amounts listed in the bank memo against each property.');
    if(known.length&&candidates.some(r=>!forSender.includes(r)))return issues(d,'The listed properties conflict with the saved sender.');
    verifySender=numbers.length===1&&!forSender.includes(candidates[0]);
    basis=numbers.length>1?'Multiple property numbers, one owner and exact total':'Property number and exact statement balance';
   }
  }
  if(!candidates.length&&!known.length){
   const exact=compatible.filter(r=>r.payToCastleCents===d.amountCents).map(r=>[r]);
   const groups=(totals.get(String(d.amountCents))??[]).filter(group=>group.every(r=>compatible.includes(r)));
   if(exact.length+groups.length===1){
    candidates=exact[0]??groups[0];
    verifySender=true;
    basis=groups.length?'Exact total for one owner’s statements':'Exact statement amount';
   }
  }
  const split=exactOwnerSplit(candidates.filter(r=>r.payToCastleCents<=d.amountCents).map(r=>({propertyId:r.id,amountCents:r.payToCastleCents})),d.amountCents);
  const selected=new Set(split.items.map(item=>item.propertyId));
  const rows=candidates.filter(r=>selected.has(r.id));
  if(!rows.length){
   return issues(d,split.status+' (Airtable).');
  }
  for(const record of rows){
   const key=statementAddress(record.property),matches=ledger.get(key)??[];
   if(!matches.some(p=>sameStatementProperty(p.name,record.property)))return issues(d,'This monthly statement has no property in the selected AR tab.',record.property);
   if(matches.length!==1||records.get(key)?.length!==1)return issues(d,'Several records share this address. Check the unit and month.',record.property);
   const property=matches[0];
   // A bare street in one directory cannot erase a city supplied by the bank.
   const area=statementArea(d.propertyReference??'');
   if(area&&area!==(statementArea(record.property)??statementArea(property.name)))
    return issues(d,'Check the city in the bank memo against the selected property.',record.property);
   if(currencyFor(property.name)&&currencyFor(property.name)!==d.currency)return issues(d,'Check the statement currency for this property.',record.property);
   if(balance(property)!==record.payToCastleCents){
    // Preserve manual-payment recognition for the existing zero-balance path.
    if(rows.length!==1||balance(property)!==0||!property.payments.some(p=>p.type==='Owner'&&p.amountCents===d.amountCents))
     return issues(d,'The monthly statement and open AR balance differ. Check earlier payments.',record.property);
   }
  }
  const property=rows.map(r=>r.property).join(' + ');
  if(verifySender&&!confirmed.has(d)){
   return {...issues(d,'Verify the sender before assigning this payment.',property),possibleStatements:rows};
  }
  return {...d,propertyReference:rows[0].property,serviceMonth:month.month,
    statementTarget:{property,month:month.label,airtable:{records:rows,basis:verifySender?'Sender confirmed · '+basis:basis}}};
 });
 // A repeated reference is handled by receipt protection. Two distinct credits
 // claiming the same statement must not be decided by the order of the files.
 const claims=new Map<string,BankDeposit[]>();
 for(const d of plans)for(const r of d.statementTarget?.airtable?.records??[]){
  const group=claims.get(r.id)??[];group.push(d);claims.set(r.id,group);
 }
 return plans.map(d=>{
  if(d.possibleStatements?.some(r=>claims.has(r.id))){
   const {possibleStatements,...rest}=d;
   return issues(rest,'Another deposit already matches this statement. Verify the references.',d.statementTarget?.property);
  }
  return d.statementTarget?.airtable?.records.some(r=>claims.get(r.id)!.some(other=>!sameBankReference(d,other)))
   ?issues(d,'Several deposits claim this statement. Verify the references.',d.statementTarget.property):d;
 });
}

export function sameStatements(before:MonthlyStatement[],after:MonthlyStatement[]){
 const signature=(rows:MonthlyStatement[])=>rows.map(r=>JSON.stringify([r.id,r.property,r.owner,r.payToCastleCents,r.payToLandlordCents,r.paymentDate,r.paymentStatus])).sort();
 return JSON.stringify(signature(before))===JSON.stringify(signature(after));
}
