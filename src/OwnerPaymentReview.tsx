import {useId,useState} from 'react';
import {CheckCircle2,Pencil,Plus,Trash2} from 'lucide-react';
import {parseOwnerAmount,priorPeriodLabel,type PriorPeriodDraft} from './owners';
import type {OwnerSuggestion,StatementProperty} from './statement-target';
import {paymentLocation} from './ledger';
import type {BankDeposit} from './bank-statement';
import type {Property, PropertyOwner} from './types';
import {balance, money, netBalance, overpaid} from './domain';
import {reviewSearch} from './bank-review-search';
import './property-owners.css';
export type OwnerReviewRow={deposit:BankDeposit;target?:StatementProperty;suggestion?:OwnerSuggestion;recordedPaymentId?:string;owner?:PropertyOwner;properties:(Property & {monthId?:string;monthLabel?:string})[];allocations:{propertyId:string;amountCents:number}[];status:string;duplicate:boolean;remainingCents?:number;previouslyAllocatedCents?:number;existingTransferId?:string;savedAllocations?:{propertyName:string;period:string;amountCents:number}[]};
export function allocationDraft(row:OwnerReviewRow):Record<string,string>{return Object.fromEntries(row.allocations.map(a=>[a.propertyId,(a.amountCents/100).toFixed(2)]));}
export function parseAllocations(values:Record<string,string>){
 return Object.entries(values)
  .filter(([,value])=>value.trim()!=='')
  .map(([propertyId,value])=>({propertyId,amountCents:parseOwnerAmount(value)}));
}
function CurrentBalance({property}:{property:Property}){
 const credit=overpaid(property);
 return <small>Outstanding: {money(balance(property))}{credit>0&&<> · Overpaid {money(credit)}</>}</small>;
}
function remainingBalance(property:Property,value:string|undefined,balancePreview?:Record<string,number>|null){
 if(balancePreview===null)return 'Complete allocations to preview';
 // A batch preview includes every allocation. For a standalone row, include its draft once.
 let remaining=balancePreview?.[property.id]??netBalance(property);
 if(!balancePreview&&value?.trim()){
  try {remaining-=parseOwnerAmount(value);} catch {return 'Enter a valid amount';}
 }
 return remaining===0?'0.00 - Paid':remaining<0?money(-remaining)+' - Credit':money(remaining)+' - Outstanding';
}
function PriorPeriodPayments({drafts,firstMonth,propertyNames,onChange}:{
 drafts:PriorPeriodDraft[];
 firstMonth:string;
 propertyNames:string[];
 onChange:(drafts:PriorPeriodDraft[])=>void;
}){
 const [year,month]=firstMonth.split('-').map(Number);
 const lastAllowed=new Date(Date.UTC(year,month-1,0)).toISOString().slice(0,7);
 const update=(index:number,patch:Partial<PriorPeriodDraft>)=>onChange(drafts.map((entry,i)=>i===index?{...entry,...patch}:entry));
 function add(){
  onChange([...drafts,{propertyName:propertyNames.length===1?propertyNames[0]:'',priorPeriod:'',amount:''}]);
 }
 return <div className="owner-prior-periods">
  {!!drafts.length&&<p className="owner-help">Before {priorPeriodLabel(firstMonth)}, payments appear only in owner history. Monthly balances stay unchanged.</p>}
  {drafts.map((entry,index)=><div className="owner-prior-entry" key={index} role="group" aria-label={`Prior Period Payment ${index+1}`}>
   <label>Property
    <select required aria-label={`Prior Period Property ${index+1}`} value={entry.propertyName} onChange={e=>update(index,{propertyName:e.target.value})}>
     <option value="">Choose Property</option>
     {propertyNames.map(name=><option key={name} value={name}>{name}</option>)}
    </select>
   </label>
   <label>Month
    <input required type="month" aria-label={`Prior Period Month ${index+1}`} min="1900-01" max={lastAllowed} placeholder="YYYY-MM" value={entry.priorPeriod} onChange={e=>update(index,{priorPeriod:e.target.value})}/>
   </label>
   <label>Amount
    <input required aria-label={`Prior Period Amount ${index+1}`} inputMode="decimal" placeholder="0.00" value={entry.amount} onChange={e=>update(index,{amount:e.target.value})}/>
   </label>
   <button type="button" className="button secondary compact" aria-label={`Remove Prior Period Payment ${index+1}`} onClick={()=>onChange(drafts.filter((_,i)=>i!==index))}>
    <Trash2 size={15} aria-hidden="true"/>Remove
   </button>
  </div>)}
  <button type="button" className="button secondary compact" onClick={add}><Plus size={16} aria-hidden="true"/>Add Prior Period Payment</button>
 </div>;
}

interface OwnerPaymentReviewProps {
 row:OwnerReviewRow;
 values:Record<string,string>;
 skipped:boolean;
 disabled:boolean;
 error?:string;
 balancePreview?:Record<string,number>|null;
 openBalances?:Record<string,number>;
 transactionNote?:string;
 onChange:(values:Record<string,string>)=>void;
 onSkip:(skip:boolean)=>void;
 onConfirmSender?:()=>void;
 onUndoSender?:()=>void;
 onEditDeposit?:(edit:{ownerName:string;reference:string})=>void;
 statementNames?:string[];
 referenceEditable?:boolean;
 nameEditable?:boolean;
 priorPeriods?:PriorPeriodDraft[];
 onPriorPeriodsChange?:(values:PriorPeriodDraft[])=>void;
 firstMonth?:string;
}
export default function OwnerPaymentReview({
 row,values,skipped,disabled,error,balancePreview,openBalances,transactionNote,onChange,onSkip,onEditDeposit,onConfirmSender,onUndoSender,
 statementNames=[],referenceEditable=false,nameEditable=true,priorPeriods=[],onPriorPeriodsChange,firstMonth,
}:OwnerPaymentReviewProps){
 const [editing,setEditing]=useState(false);
 const [query,setQuery]=useState('');
 const nameListId=useId();
 let total:number|null=null;
 try {
  // Keep the available amount visible while another row is still blank.
  const amounts=[...Object.values(values),...priorPeriods.map(entry=>entry.amount)];
  total=amounts.reduce((sum,value)=>value.trim()?sum+parseOwnerAmount(value):sum,0);
 }catch{/* Validation below gives the exact reason. */}
 const propertyNames=row.owner?.propertyNames??[];
 const canApplyPrior=onPriorPeriodsChange&&firstMonth&&firstMonth>'1900-01'&&propertyNames.length>0;
 const canAllocate=!!row.owner&&!!row.deposit.reference&&!row.duplicate&&(row.properties.length>0||propertyNames.length>0);
 const available=row.remainingCents??row.deposit.amountCents,previouslyApplied=row.previouslyAllocatedCents??0;
 const unallocated=total===null?null:available-total;
 const assignedToTarget=!!row.target && !!values[row.target.id]?.trim() && !!transactionNote && !skipped && !error;
 const simpleMatch=assignedToTarget && unallocated===0 && !priorPeriods.length &&
  Object.values(values).filter(value=>value.trim()).length===1;
 const compact=simpleMatch && !editing;
 const monthly=row.deposit.statementTarget?.airtable;
 const matches=reviewSearch(query);
 const visibleProperties=row.properties.filter(property=>values[property.id]?.trim()||
  matches(property.name,property.monthLabel,money(balance(property))));
 return <section className="owner-payment-review">
  <header><div>
   <h4>{row.deposit.statementTarget&&row.deposit.ownerName||row.owner?.name||row.deposit.ownerName||'Unknown Owner'}</h4>
   <small>{row.deposit.date} · Account Ending {row.deposit.account} · Reference: {row.deposit.reference||'Not readable'}{row.owner&&!row.owner.active?' · Inactive owner':''}</small>
  </div><strong title="Original statement amount — cannot be edited">{row.deposit.currency??'Unconfirmed Currency'} {money(row.deposit.amountCents)}</strong></header>
  {row.recordedPaymentId && row.target ? <div className="owner-target-match recorded">
   <strong><CheckCircle2 size={16}/>Already Recorded</strong>
   <p>{row.target.name} · {row.target.monthLabel} · {paymentLocation(row.recordedPaymentId,row.target.payments.findIndex(p=>p.id===row.recordedPaymentId))}</p>
   <p>Zero balance. This import won’t add or verify a payment.</p>
  </div> : row.deposit.statementTarget ? <div className="owner-target-match" data-review={skipped||!!error}>
   <strong>{!skipped&&transactionNote && <CheckCircle2 size={16}/>}
    {row.duplicate?row.status:skipped&&row.allocations.length?'Skipped':transactionNote&&!skipped?
     (assignedToTarget?(monthly?'Matched With Airtable':'Matched By Property And Month'):'Ready To Apply'):row.status}
   </strong>
   {monthly?<><p>{monthly.basis} · {row.deposit.statementTarget.month}</p>
    {monthly.records.map(record=><p key={record.id}>
     {record.property} · {money(record.payToCastleCents)}{record.owner&&<> · {record.owner}</>}
     {record.paymentStatus&&<> · {record.paymentStatus} in Airtable</>}{record.paymentDate&&<> · {record.paymentDate.slice(0,10)}</>}
    </p>)}</>:<p>{row.target?.name||row.deposit.statementTarget.property||row.deposit.ownerName||'Property Missing'} · {row.target?.monthLabel||row.deposit.statementTarget.month||'Reporting Month Missing'}</p>}
   {compact && row.target && <p className="owner-target-balance">
    <span>Apply Now <b>{money(total)}</b></span>
    <span>After Import <b>{remainingBalance(row.target,values[row.target.id],balancePreview)}</b></span>
   </p>}
   {row.owner&&!row.suggestion&&assignedToTarget&&row.owner.name!==row.deposit.ownerName&&<p>Owner · {row.owner.name}</p>}
   {row.suggestion&&!skipped&&<p>{row.suggestion.create?'Proposed New Owner':'Proposed Owner Link'}{row.suggestion.profile.name!==row.deposit.ownerName&&<> · {row.suggestion.profile.name}</>}</p>}
   {onUndoSender&&<button type="button" className="button secondary compact" disabled={disabled} onClick={onUndoSender}>Undo Sender Confirmation</button>}
   {!row.duplicate&&row.deposit.possibleStatements&&onConfirmSender&&<>
    <p>The amount matches Airtable. Verify that {row.deposit.ownerName} paid for {row.deposit.possibleStatements[0].owner||'this property'} before using this suggestion.</p>
    {row.deposit.possibleStatements.map(r=><p key={r.id}>{r.property} · {money(r.payToCastleCents)}</p>)}
    <button type="button" className="button secondary compact" disabled={disabled} onClick={onConfirmSender}>Confirm Sender And Match</button>
   </>}
  </div> : <p className="owner-help">{skipped?`Skipped · ${row.status}`:transactionNote?'Ready To Apply':row.status}</p>}
  {!!row.savedAllocations?.length&&<div className="owner-target-match recorded">
   <strong>Previously Applied</strong>
   {row.savedAllocations.map((a,i)=><p key={i}>{a.propertyName} · {a.period} · {money(a.amountCents)}</p>)}
  </div>}
  <details className="bank-memo">
   <summary>Statement Details{row.deposit.sourceRow?' · Row '+row.deposit.sourceRow:''}</summary>
   <p>{row.deposit.source}{row.deposit.sheet&&' / '+row.deposit.sheet}</p>
   {row.deposit.description&&<p><strong>Statement Memo: </strong>{row.deposit.description}</p>}
   {row.deposit.sourceDescription&&row.deposit.sourceDescription!==row.deposit.description&&
    <p><strong>Original Statement Text</strong> · {row.deposit.sourceDescription}</p>}
  </details>
  {row.deposit.propertyReference&&!row.deposit.statementTarget&&<p className="owner-help"><strong>Property Reference: </strong>{row.deposit.propertyReference}
  {row.deposit.serviceMonth&&<> · Reporting Month: {row.deposit.serviceMonth}</>}</p>}
  {editing&&!skipped&&!row.duplicate&&onEditDeposit&&(nameEditable||referenceEditable)&&<div className="owner-deposit-edit">
   <label>Statement Name
    <input disabled={disabled} readOnly={!nameEditable} list={nameListId} placeholder="Search saved statement names" value={row.deposit.ownerName??""}
     onChange={e=>{setQuery('');onEditDeposit({ownerName:e.target.value,reference:row.deposit.reference});}}/>
    <datalist id={nameListId}>{statementNames.map(name=><option key={name} value={name}/>)}</datalist>
   </label>
   <label>Transaction Reference
    <input disabled={disabled} readOnly={!referenceEditable} value={row.deposit.reference}
     onChange={e=>onEditDeposit({ownerName:row.deposit.ownerName??"",reference:e.target.value})}/>
   </label>
   <small>{referenceEditable?'Use the bank reference or skip this deposit. ':''}{row.deposit.statementTarget?'Edits refresh the match.':'Edits clear the amounts below.'}</small>
  </div>}
  {canAllocate&&!skipped&&!row.recordedPaymentId&&!compact&&<fieldset disabled={disabled||skipped}>
   <div className="owner-split-total" aria-live="polite" data-over={unallocated!==null&&unallocated<0}>
    <span>Received: {money(row.deposit.amountCents)}</span>
    {previouslyApplied>0&&<span>Previously Applied: {money(previouslyApplied)}</span>}
    <span>Apply Now: {money(total)}</span>
    <strong>{unallocated!==null&&unallocated<0?'Over By: '+money(-unallocated):'Unallocated: '+money(unallocated)}</strong>
   </div>
   {row.properties.length>0&&<p className="owner-help"><strong>Bundle Amount</strong> {money(row.deposit.amountCents)} is for reference. Excess payments become property credits.</p>}
   {row.properties.length>4&&<label className="bank-match-select">Find A Property Or Month
    <input type="search" value={query} placeholder="Property, month or outstanding amount" onChange={e=>setQuery(e.target.value)}/>
    {query&&<small>Rows with amounts stay visible.</small>}
   </label>}
   {!visibleProperties.length&&query&&<p className="owner-help">No properties match this search.</p>}
   {visibleProperties.map(property=>{
    const value=values[property.id]??'';
    const due=openBalances?.[property.id]??balancePreview?.[property.id]??balance(property);
    const amount=Math.min(unallocated??0,due);
    const label=property.name+(property.monthLabel?' - '+property.monthLabel:'');
    const id=`${nameListId}-allocation-${property.id}`;
    const setAmount=(next:string)=>onChange({...values,[property.id]:next});
    return <div className="owner-allocation" key={property.id} data-applied={!!value.trim()}>
     <label htmlFor={id}><strong>{property.name}</strong>{property.monthLabel&&<span> · {property.monthLabel}</span>}<CurrentBalance property={property}/></label>
     <small className="owner-allocation-result">After Import: {remainingBalance(property,value,balancePreview)}</small>
     <div className="owner-amount-controls">
      {value.trim()?<button type="button" aria-label={`Clear Amount For ${label}`} onClick={()=>setAmount('')}>Clear</button>
       :amount>0&&<button type="button" aria-label={`Fill ${money(amount)} For ${label}`} onClick={()=>setAmount((amount/100).toFixed(2))}>Fill {money(amount)}</button>}
      <input id={id} aria-label={`Allocate to ${label}`} inputMode="decimal" placeholder="0.00" value={value} onChange={e=>setAmount(e.target.value)}/>
     </div>
    </div>;
   })}
   {canApplyPrior&&<PriorPeriodPayments drafts={priorPeriods} onChange={onPriorPeriodsChange} firstMonth={firstMonth} propertyNames={propertyNames}/>}
   {!onPriorPeriodsChange&&!row.suggestion&&<p className="owner-help owner-prior-unavailable">Update the backend to record prior period payments.</p>}
  </fieldset>}
  {transactionNote&&!skipped&&!compact&&<details className="bank-memo"><summary>Transaction Note</summary><p>{transactionNote}</p></details>}
  {error&&!skipped&&!row.duplicate&&<p className="import-warning" role="status">{error}</p>}
  {!row.duplicate&&!row.recordedPaymentId&&<footer className="owner-review-actions"><label className="owner-skip"><input type="checkbox" checked={skipped} disabled={disabled} onChange={e=>{onSkip(e.target.checked);if(!e.target.checked)setEditing(true);}}/>Skip this deposit</label><button type="button" className="button secondary compact" disabled={disabled} onClick={()=>{setEditing(!(editing&&simpleMatch));onSkip(false);}}>{editing&&simpleMatch?'Done':<><Pencil size={15} aria-hidden="true"/>Edit</>}</button></footer>}
 </section>;
}
