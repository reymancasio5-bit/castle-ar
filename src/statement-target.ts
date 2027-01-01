import type {BankDeposit} from './bank-statement.ts';
import type {Month,Property,PropertyOwner} from './types.ts';
import {netBalance} from './domain.ts';
import {accountDirectory} from './bank-account.ts';

export const ownerKey=(value:string)=>value.trim().replace(/\s+/g,' ').toLowerCase();
export const ownerBankNames=(value:string)=>value.split(/\r?\n/).map(name=>name.trim()).filter(Boolean);

// Only the location tags used in the monthly property directory can be omitted.
// Keep building numbers, unit numbers, directions and the entire street name.
const area = /^(?:tor|mtl|lonq|bro|gat|grg|rhl|usmyr|sur|rmd|mar|nia|bar|mac|ott|van|has|usnash|pic|cham|inn|ptp|bur|wat|mis|nwm|oak|osh|smlm|pen|kit|rlh|aur|stc|ajx) (?=\d)/;
const streetWords:Record<string,string> = {
  boulevard:'blvd', street:'st', avenue:'ave', drive:'dr', road:'rd', lane:'ln', court:'ct',
  apartment:'unit', apt:'unit', suite:'unit', ste:'unit'
};
const address = (value:string) => ownerKey(value).normalize('NFKC')
  .replace(/^montr[ée]al (?=\d)/,'mtl ').replace(/^toronto (?=\d)/,'tor ')
  .replace(/#/g,' unit ').replace(/[.,]/g,' ').replace(/\s+[-–—]\s+|[-–—](?=\s*(?:unit|apt|suite)\b)/g,' ')
  .replace(/[a-z]+/g,word=>Object.hasOwn(streetWords,word)?streetWords[word]:word)
  .replace(/\s+/g,' ').trim();
const includesName = (names:string[],value:string) => names.some(name=>ownerKey(name)===ownerKey(value));
export const statementAddress=(value:string)=>address(value).replace(area,'');
export const statementArea=(value:string)=>address(value).match(area)?.[0].trim();
export function matchesStatementCurrency(property:string,currency:BankDeposit['currency']){
 const tag=statementArea(property.replace(/^([a-z]+)(?=\d)/i,'$1 '));
 if(tag==='usmyr'||tag==='usnash'||/^(?:USMyr|USNash)\b/i.test(property)||/^\d+ Pit Crew Dr(?:ive)?\b/i.test(property))return currency==='USD';
 return !tag||currency==='CAD';
}

// A bank memo may omit the final street type. Never discard two different
// street types, the unit, or a direction when comparing addresses.
export function memoStreet(value:string){
 return statementAddress(value).replace(/\bspeed way\b/g,'speedway').replace(/(\d)([a-z]{2,})/g,'$1 $2');
}
export const streetType=/ (?:st|dr|ave|rd|ct|ln|blvd)$/;
export function sameMemoStreet(text:string,property:string){
 return !!text&&!!property&&(text===property||text===property.replace(streetType,'')||text.replace(streetType,'')===property);
}

export function memoNumbers(memo:string){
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
export function sameStatementProperty(left:string,right:string){
 const a=address(left),b=address(right);
 return !!a&&!!b&&(a===b||a.replace(area,'')===b||a===b.replace(area,''));
}

export type StatementProperty = Property & {monthId:string;monthLabel:string;monthKey:string};
export type OwnerSuggestion = {profile:PropertyOwner;create:boolean;alias:boolean;assign:boolean};
export type StatementMatch = {
  target?:StatementProperty;
  split?:StatementProperty[];
  owner?:PropertyOwner;
  suggestion?:OwnerSuggestion;
  recordedPaymentId?:string;
  issue?:string;
};

// Expand a verified multi-property receipt only for the owner/profile checks.
// It still has a single bank reference, a single transfer and one atomic save.
export function statementMatches(deposits: BankDeposit[], months: Month[], owners: PropertyOwner[]) {
  const parts=new Map<BankDeposit,BankDeposit[]>();
  const expanded=deposits.flatMap(deposit=>{
    const records=deposit.statementTarget?.airtable?.records;
    if(!records || records.length<2)return [deposit];
    const rows=records.map(record=>({...deposit,propertyReference:record.property,amountCents:record.payToCastleCents}));
    parts.set(deposit,rows);
    return rows;
  });
  const matches=individualMatches(expanded,months,owners);
  for(const [deposit,rows] of parts){
    const group=rows.map(row=>matches.get(row)!);
    for(const row of rows)matches.delete(row);
    const first=group[0];
    if(group.some(m=>!m.target||!m.owner||m.issue||m.recordedPaymentId||m.owner.id!==first.owner?.id) ||
       new Set(group.map(m=>m.target?.id)).size!==rows.length){
      matches.set(deposit,{issue:'Review the split. A property is missing, already paid or linked to a different owner.'});
      continue;
    }
    const split=group.map(m=>m.target!);
    const profile=group.reduce<PropertyOwner|undefined>((prior,m)=>mergeOwnerSuggestion(prior,m.owner!),undefined)!;
    const proposal=group.find(m=>m.suggestion)?.suggestion;
    matches.set(deposit,{target:first.target,split,owner:profile,
      suggestion:proposal&&{...proposal,profile,assign:group.some(m=>m.suggestion?.assign)}});
  }
  return matches;
}

function individualMatches(deposits: BankDeposit[], months: Month[], owners: PropertyOwner[]) {
  const results=new Map<BankDeposit,StatementMatch>();
  if(!deposits.some(d=>d.kind==='owner' && d.statementTarget))return results;
  const properties=months.flatMap(m=>m.properties.filter(p=>!p.bundleOnly).map(p=>({
    ...p,monthId:m.id,monthLabel:m.label,monthKey:m.month,key:address(p.name)
  })));
  const accounts=accountDirectory();
  for(const row of deposits)accounts.observe(row.account,row.accountIdentity,row.currency);
  const newProfiles=new Map<string,PropertyOwner>();
  const senderOwners=new Map<string,Set<string>>();
  const propertyOwners=new Map<string,Set<string>>();
  const existingCandidates=new Map<string,Set<string>>();
  function track(map:Map<string,Set<string>>,key:string,value:string){
    const entries=map.get(key)??new Set<string>();
    entries.add(value);map.set(key,entries);
  }
  for(const deposit of deposits){
    const fields=deposit.statementTarget;
    if(!fields||deposit.kind!=='owner')continue;
    const match:StatementMatch={};
    results.set(deposit,match);
    if(fields.issue||!deposit.serviceMonth||!deposit.propertyReference){
      match.issue=fields.issue||'Check the property and reporting month in the file.';
      continue;
    }
    const period=months.filter(m=>m.month===deposit.serviceMonth);
    if(period.length!==1){
      match.issue=period.length?'Several tabs have this reporting month.':'Reporting month is missing from the monthly records.';
      continue;
    }
    const key=address(deposit.propertyReference);
    const matches=properties.filter(p=>p.monthKey===deposit.serviceMonth && key &&
      (p.key===key || p.key.replace(area,'')===key || p.key===key.replace(area,'')));
    if(matches.length!==1){
      match.issue=matches.length?'Several properties match this address and month. Check the unit.':'Property not found in the specified month. Check the address and unit.';
      continue;
    }
    const target=matches[0];
    if(!matchesStatementCurrency(target.name,deposit.currency)||!matchesStatementCurrency(deposit.propertyReference,deposit.currency)){
      match.issue='Check the statement currency for this property.';
      continue;
    }
    const tag=statementArea(deposit.propertyReference);
    if(!fields.airtable&&tag&&tag!==statementArea(target.name)){
      match.issue='Check the city in the file against the selected property.';
      continue;
    }
    match.target=target;
    const manual=target.payments.filter(payment=>payment.type==='Owner' && payment.amountCents===deposit.amountCents &&
      !payment.bankDate && !payment.bankDetails && payment.bankCents===null && payment.bundleCents===null &&
      !payment.verifiedBySystem && !payment.payoutDate);
    if(manual.length){
      if(manual.length===1 && netBalance(target)===0){
        match.recordedPaymentId=manual[0].id;
        const key=deposit.reference ? accounts.key(deposit.account,deposit.accountIdentity,deposit.reference) : 'unreferenced-'+results.size;
        track(existingCandidates,manual[0].id,key);
      }else match.issue='A manual payment for this amount exists. Review it before adding another payment.';
      continue;
    }
    const sender=deposit.ownerName?.trim().replace(/\s+/g,' ')??'';
    if(!sender || sender.length>160 || /^[=+@-]/.test(sender) || /^(unknown( owner)?|n\/?a|autodeposit|unidentified)$/i.test(sender)){
      match.issue='Check the sender name in the statement.';
      continue;
    }
    const senderKey=ownerKey(sender);
    const byBank=owners.filter(o=>includesName(ownerBankNames(o.bankName),sender));
    const byName=owners.filter(o=>ownerKey(o.name)===senderKey);
    const mapped=owners.filter(o=>includesName(o.propertyNames,target.name));
    const candidates=new Set([...byBank,...byName,...mapped]);
    if(candidates.size>1){
      match.issue='The sender or property points to different owner profiles. Review the assignment.';
      continue;
    }
    const existing=byBank[0]??byName[0]??mapped[0];
    if(existing && !existing.active){match.issue='The mapped owner is inactive. Review the assignment.';continue;}
    if(!existing && !newProfiles.has(senderKey)){
      newProfiles.set(senderKey,{id:'bank-'+crypto.randomUUID(),name:sender,bankName:sender,email:'',notes:'',active:true,propertyNames:[]});
    }
    const profile=existing??newProfiles.get(senderKey)!;
    const alias=!!existing && !byBank.length;
    const assign=!mapped.length;
    const owner={
      ...profile,
      bankName:alias?[profile.bankName,sender].join('\n'):profile.bankName,
      propertyNames:assign?[...profile.propertyNames,target.name]:profile.propertyNames
    };
    match.owner=owner;
    if(alias||assign)match.suggestion={profile:owner,create:!existing,alias,assign};
    track(senderOwners,senderKey,owner.id);
    track(propertyOwners,ownerKey(target.name),owner.id);
  }
  for(const [deposit,match] of results){
    if(match.recordedPaymentId && existingCandidates.get(match.recordedPaymentId)!.size>1){
      delete match.recordedPaymentId;
      match.issue='Several deposits match the same manual payment. Check the bank references.';
    }
    if(match.target && match.owner && ((senderOwners.get(ownerKey(deposit.ownerName!))?.size??0)>1 ||
        (propertyOwners.get(ownerKey(match.target.name))?.size??0)>1)){
      delete match.suggestion;delete match.owner;
      match.issue='Conflicting owner assignments in this file. Review the statement names.';
    }
  }
  return results;
}

/** Combine only the suggestions whose deposits are actually included in the import. */
export function mergeOwnerSuggestion(previous:PropertyOwner|undefined, next:PropertyOwner):PropertyOwner{
  if(!previous)return next;
  const bankNames=ownerBankNames(previous.bankName);
  return {...previous,
    bankName:[...bankNames,...ownerBankNames(next.bankName).filter(name=>!includesName(bankNames,name))].join('\n'),
    propertyNames:[...previous.propertyNames,...next.propertyNames.filter(name=>!includesName(previous.propertyNames,name))]
  };
}
