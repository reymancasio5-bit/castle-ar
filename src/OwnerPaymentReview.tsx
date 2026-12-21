import {useId,useState} from 'react';
import {Pencil,Plus,Trash2} from 'lucide-react';
import {parseOwnerAmount,priorPeriodLabel,type PriorPeriodDraft} from './owners';
import type {BankDeposit} from './bank-statement';
import type {Property, PropertyOwner} from './types';
import {balance, money, netBalance, overpaid} from './domain';
import './property-owners.css';
export type OwnerReviewRow={deposit:BankDeposit;owner?:PropertyOwner;properties:(Property & {monthId?:string;monthLabel?:string})[];allocations:{propertyId:string;amountCents:number}[];status:string;duplicate:boolean;remainingCents?:number;previouslyAllocatedCents?:number;existingTransferId?:string};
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
  <p className="owner-help">For charges before {priorPeriodLabel(firstMonth)}, enter each property and month separately. These payments appear in owner history and leave monthly balances unchanged.</p>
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
 transactionNote?:string;
 onChange:(values:Record<string,string>)=>void;
 onSkip:(skip:boolean)=>void;
 onEditDeposit?:(edit:{ownerName:string;reference:string})=>void;
 statementNames?:string[];
 referenceEditable?:boolean;
 priorPeriods?:PriorPeriodDraft[];
 onPriorPeriodsChange?:(values:PriorPeriodDraft[])=>void;
 firstMonth?:string;
}
export default function OwnerPaymentReview({
 row,values,skipped,disabled,error,balancePreview,transactionNote,onChange,onSkip,onEditDeposit,
 statementNames=[],referenceEditable=false,priorPeriods=[],onPriorPeriodsChange,firstMonth,
}:OwnerPaymentReviewProps){
 const [editing,setEditing]=useState(false);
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
 return <section className="owner-payment-review">
  <header><div><h4>{row.owner?.name??row.deposit.ownerName??'Unknown owner'}</h4><small>{row.deposit.source} · Checking {row.deposit.account} · {row.deposit.date}</small><small>Reference: {row.deposit.reference||'Not readable'}{row.owner&&!row.owner.active?' · Inactive owner':''}</small></div><strong title="Original statement amount — cannot be edited">{row.deposit.currency??'Unconfirmed Currency'} {money(row.deposit.amountCents)}</strong></header>
  <p className="owner-help">{skipped?`Skipped · ${row.status}`:transactionNote?'Ready To Apply':row.status}</p>{row.deposit.sourceDescription&&<details className="owner-original-evidence"><summary>Original Statement Text</summary><p>{row.deposit.sourceDescription}</p></details>}
  {row.deposit.description&&<p className="owner-help"><strong>Statement Memo: </strong>{row.deposit.description}</p>}
  {row.deposit.propertyReference&&<p className="owner-help"><strong>Property Reference: </strong>{row.deposit.propertyReference}
  {row.deposit.serviceMonth&&<> · Reporting Month: {row.deposit.serviceMonth}</>}</p>}
  {editing&&!skipped&&!row.duplicate&&onEditDeposit&&<div className="owner-deposit-edit"><label>Statement Name<input disabled={disabled} list={nameListId} value={row.deposit.ownerName??""} onChange={e=>onEditDeposit({ownerName:e.target.value,reference:row.deposit.reference})}/><datalist id={nameListId}>{statementNames.map(name=><option key={name} value={name}/>)}</datalist></label><label>Transaction Reference<input disabled={disabled} readOnly={!referenceEditable} value={row.deposit.reference} onChange={e=>onEditDeposit({ownerName:row.deposit.ownerName??"",reference:e.target.value})}/></label><small>Use the authentic bank reference; request more complete bank details if it is missing. The received amount is fixed. You may apply part now and keep the remainder for other months.</small></div>}
  {canAllocate&&!skipped&&<fieldset disabled={disabled||skipped}>
   {row.properties.length>0&&<p className="owner-help"><strong>Bundle Amount</strong> shows {money(row.deposit.amountCents)} for reference on each selected property. Monthly allocations reduce the property balance for the month shown. Any excess stays with the property as a credit. Leave unused months blank.</p>}
   {row.properties.map(property=><div className="owner-allocation" key={property.id}>
    <label htmlFor={`owner-allocation-${row.deposit.reference}-${property.id}`}>{property.name}{property.monthLabel&&<small>{property.monthLabel}</small>}<CurrentBalance property={property}/></label>
    <input id={`owner-allocation-${row.deposit.reference}-${property.id}`} aria-label={`Allocate to ${property.name}${property.monthLabel?` - ${property.monthLabel}`:''}`} inputMode="decimal" placeholder="0.00" value={values[property.id]??''} onChange={e=>onChange({...values,[property.id]:e.target.value})}/>
    <small className="owner-allocation-result">After Import: {remainingBalance(property,values[property.id],balancePreview)}</small>
   </div>)}
   {canApplyPrior&&<PriorPeriodPayments drafts={priorPeriods} onChange={onPriorPeriodsChange} firstMonth={firstMonth} propertyNames={propertyNames}/>}
   {!onPriorPeriodsChange&&<p className="owner-help owner-prior-unavailable">Update the backend to record prior period payments.</p>}
   <div className="owner-split-total" aria-live="polite">
    <span>Received: {money(row.deposit.amountCents)}</span>
    {previouslyApplied>0&&<span>Previously Applied: {money(previouslyApplied)}</span>}
    <span>Apply Now: {money(total)}</span>
    <strong>Unallocated: {money(total===null?null:available-total)}</strong>
   </div>
  </fieldset>}
  {transactionNote&&!skipped&&<div className="owner-transaction-note"><strong>Transaction Note</strong><p>{transactionNote}</p></div>}
  {error&&!skipped&&!row.duplicate&&<p className="import-warning" role="status">{error}</p>}
  {!row.duplicate&&<footer className="owner-review-actions"><label className="owner-skip"><input type="checkbox" checked={skipped} disabled={disabled} onChange={e=>{onSkip(e.target.checked);if(!e.target.checked)setEditing(true);}}/>Skip this deposit for now</label><button type="button" className="button secondary compact" disabled={disabled} onClick={()=>{setEditing(true);onSkip(false);}}><Pencil size={15} aria-hidden="true"/>Edit</button></footer>}
 </section>;
}
