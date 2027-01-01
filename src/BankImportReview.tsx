import {sameBankReference,validSourceAccount} from './bank-account';
import {Fragment,useState} from 'react';
import {Search} from 'lucide-react';
import type {BankReceipt} from './types';
import {depositSearch,reviewSearch} from './bank-review-search';
import type {BankDeposit,BankImportExclusion} from './bank-statement';
import type {matchStatement} from './bank-statement';
import {money} from './domain';

export const BANK_REVIEW_PAGE_SIZE=20;
export function BankReviewPager({page,total,onPage,label}:{page:number;total:number;onPage:(page:number)=>void;label:string}){
 const pages=Math.max(1,Math.ceil(total/BANK_REVIEW_PAGE_SIZE)),current=Math.min(page,pages-1);
 if(pages<=1)return null;
 const first=current*BANK_REVIEW_PAGE_SIZE+1,last=Math.min((current+1)*BANK_REVIEW_PAGE_SIZE,total);
 return <nav className="bank-review-pagination" aria-label={label}>
  <span role="status" aria-atomic="true">{first===last?first:`${first}–${last}`} Of {total}</span>
  <div>
   <button type="button" className="import-button import-button-secondary" disabled={current===0} onClick={()=>onPage(current-1)}>Previous</button>
   <button type="button" className="import-button import-button-secondary" disabled={current===pages-1} onClick={()=>onPage(current+1)}>Next</button>
  </div>
 </nav>;
}
export function BankSourceSummary({deposits,excluded,ready,needsDetails,hasPriorPeriods,recorded=0,hasDuplicates=false}:{deposits:BankDeposit[];excluded:BankImportExclusion[];ready:number;needsDetails:number;hasPriorPeriods?:boolean;recorded?:number;hasDuplicates?:boolean}){
 const totals=new Map<string,{parsed:number;excluded:number;unknown:number}>();
 for(const [items,key] of [[deposits,'parsed'],[excluded,'excluded']] as const)for(const item of items){const currency=item.currency??'Currency Unconfirmed',value=totals.get(currency)??{parsed:0,excluded:0,unknown:0};if(item.amountCents===null)value.unknown++;else value[key]+=item.amountCents;totals.set(currency,value);}
 return <section className="bank-source-summary" aria-labelledby="bank-summary-title">
  <h3 id="bank-summary-title">Import Summary</h3>
  <div className="import-counts">
   <div><strong>{deposits.length}</strong><span>Deposits Found</span></div>
   <div data-tone={ready?'ready':undefined}><strong>{ready}</strong><span>{hasPriorPeriods?'Allocations Ready':'Payment Rows Ready'}</span></div>
   <div data-tone={needsDetails?'review':undefined}><strong>{needsDetails}</strong><span>To Review</span></div>
   <div><strong>{excluded.length}</strong><span>Excluded Rows</span></div>
  </div>
  {recorded>0&&<p><strong>{recorded} Already Recorded</strong></p>}
  {hasDuplicates&&<p>File totals include repeats. Duplicate deposits won’t be saved.</p>}
  <div className="bank-currency-totals">{[...totals].map(([currency,amount])=><div key={currency}>
   <strong>{currency}</strong>
   <span>Deposits In File {money(amount.parsed)}</span>
   {(amount.excluded>0||amount.unknown>0)&&<span>Excluded {money(amount.excluded)}{amount.unknown>0?` · ${amount.unknown} unreadable amount${amount.unknown===1?'':'s'}`:''}</span>}
  </div>)}</div>
 </section>;
}
export function BankExcludedCredits({rows,onReviewOwner,disabled}:{rows:BankImportExclusion[];onReviewOwner:(index:number)=>void;disabled:boolean}){
 const [page,setPage]=useState(0),current=Math.min(page,Math.max(0,Math.ceil(rows.length/BANK_REVIEW_PAGE_SIZE)-1));
 if(!rows.length)return null;
 return <details className="bank-excluded-credits"><summary>Excluded Credits And Rows ({rows.length})</summary><p>Confirm the sender and bank reference before including a credit.</p><div className="bank-exclusion-list">{rows.slice(current*BANK_REVIEW_PAGE_SIZE,(current+1)*BANK_REVIEW_PAGE_SIZE).map((row,index)=><article key={`${current}-${index}`} className="bank-exclusion-card"><header><strong>{row.amountCents===null?'Unreadable Amount':`${row.currency??'Unconfirmed Currency'} ${money(row.amountCents)}`}</strong><span>{row.date||'Date Unavailable'}</span></header><p>{row.description||'Description Unavailable'}</p><small>{row.source}{row.sheet?` / ${row.sheet}`:''}{row.sourceRow?` · Row ${row.sourceRow}`:''}</small><p className="bank-exclusion-reason">{row.reason}</p>{row.reviewable&&<button className="import-button import-button-secondary" disabled={disabled||!row.date||!row.currency||!validSourceAccount(row.account??'',row.accountIdentity)} onClick={()=>onReviewOwner(current*BANK_REVIEW_PAGE_SIZE+index)}>Review As Owner Payment</button>}</article>)}</div><BankReviewPager page={current} total={rows.length} onPage={setPage} label="Excluded Credits Pages"/></details>;
}
type PlatformRow = ReturnType<typeof matchStatement>['rows'][number];
type Payout = PlatformRow['payments'][number];
// An explicit empty list prevents the matcher from falling back to an automatic choice.
export const NO_PAYOUTS=JSON.stringify([]);
export function payoutSkipped(row:PlatformRow,selected?:string){
 return selected===NO_PAYOUTS&&row.candidates.length>0;
}

export function DepositSearch({label, value, onChange, found, total, disabled}:{
 label:string; value:string; onChange:(value:string)=>void; found:number; total:number; disabled:boolean;
}){
 if(total<4&&!value)return null;
 return <div className="bank-review-filter">
  <label><Search size={16} aria-hidden="true"/>
   <input type="search" aria-label={label} placeholder="Search by name, date, amount or reference" disabled={disabled}
    value={value} onChange={e=>onChange(e.target.value)}/>
  </label>
  {value&&<><span role="status">{found} Of {total} Shown</span>
   <button type="button" className="import-text-button" disabled={disabled} onClick={()=>onChange('')}>Clear Search</button>
   <small>Saving includes ready payments outside this search.</small>
  </>}
 </div>;
}

const payoutTotal=(payments:Payout[])=>payments.reduce((sum,item)=>sum+(item.payment.amountCents??0),0);
const payoutRow=(paymentId:string)=>paymentId.split(':').at(-1);

export function BankResultFilter({label,states,value,onChange,disabled}:{
 label:string;states:string[];value:string;onChange:(value:string)=>void;disabled:boolean;
}){
 if(states.length<10&&!value)return null;
 const counts=new Map<string,number>();
 for(const status of states)counts.set(status,(counts.get(status)??0)+1);
 if(value&&!counts.has(value))counts.set(value,0);
 return <div className="bank-result-filter">
  <label>{label}<select disabled={disabled} value={value} onChange={event=>onChange(event.target.value)}>
   <option value="">All Results ({states.length})</option>
   {[...counts].map(([status,count])=><option key={status} value={status}>{status} ({count})</option>)}
  </select></label>
  {value&&<small>Saving includes ready payments outside this filter.</small>}
 </div>;
}

export function BankPlatformMatches({rows,receipts=[],selections,onSelect,disabled}:{
 rows:PlatformRow[]; receipts?:BankReceipt[]; selections:Record<string,string>;
 onSelect:(key:string,value:string)=>void; disabled:boolean;
}){
 const [page,setPage]=useState(0),[query,setQuery]=useState('');
 const [filter,setFilter]=useState('');
 if(!rows.length)return null;
 const matches=depositSearch(query);
 const states=rows.map(row=>payoutSkipped(row,selections[row.selectionKey])?'Skipped':row.status==='Ready'?'Ready':
  row.status.startsWith('No matching')?'No Matching Bundle':/already|duplicate|fully allocated/i.test(row.status)?'Already Recorded Or Repeated':'To Review');
 const filtered=rows.map((row,index)=>({row,index})).filter(({row,index})=>(!filter||filter===states[index])&&(!query||
  matches(row.deposit,row.selectablePayments.map(item=>item.property+' '+item.monthLabel).join(' '))));
 const current=Math.min(page,Math.max(0,Math.ceil(filtered.length/BANK_REVIEW_PAGE_SIZE)-1));
 return <section aria-labelledby="bank-platform-title">
  <div className="import-section-heading"><h3 id="bank-platform-title">Platform Deposits</h3><span>{rows.length} {rows.length===1?'Deposit':'Deposits'}</span></div>
  <BankResultFilter label="Payout Results" states={states} value={filter} onChange={value=>{setFilter(value);setPage(0);}} disabled={disabled}/>
  {filter==='No Matching Bundle'&&<p className="owner-help">Check that the platform payout report has been imported with its bundle amounts and bank details. A deposit alone does not identify the reservations it covers.</p>}
  <DepositSearch label="Search Platform Deposits" value={query} onChange={value=>{setQuery(value);setPage(0);}}
   found={filtered.length} total={rows.length} disabled={disabled}/>
  {filtered.length>0&&<div className="import-table-scroll bank-platform-scroll" role="region" aria-label="Platform Deposit Matches" tabIndex={0}>
   <table className="import-table bank-platform-table">
    <thead><tr><th>Statement / Account</th><th>Bank Date / Amount</th><th>Matched Payments</th><th>Result</th></tr></thead>
    <tbody>{filtered.slice(current*BANK_REVIEW_PAGE_SIZE,(current+1)*BANK_REVIEW_PAGE_SIZE).map(({row,index})=>{
     const {deposit,selectionKey,selectablePayments,payments,status}=row;
     const selected=selections[selectionKey]??'';
     const skipped=payoutSkipped(row,selected);
     const single=row.candidates.length===1&&selectablePayments.length===1&&
      (status==='Ready'||status.startsWith('Choose')||!!selected)?selectablePayments[0]:undefined;
     const canChoose=!single&&row.candidates.length>0&&(selectablePayments.length>1||status.startsWith('Choose')||!!selected);
     const receipt=selectablePayments.length?receipts.find(item=>sameBankReference(item,deposit)):undefined;
     const previous=receipt?.allocations.reduce((sum,item)=>sum+item.amountCents,0)??0;
     const available=deposit.amountCents-previous;
     const remainder=available-payoutTotal(payments);
     const ready=status==='Ready';
     return <Fragment key={index}>
      <tr>
       <td data-label="Statement / Account">
        <strong>{deposit.platform??'Airbnb'} · Account Ending {deposit.account}</strong>
        <small>{deposit.source}{deposit.sheet&&' / '+deposit.sheet}{deposit.sourceRow?' · Row '+deposit.sourceRow:''}</small>
        <small>Reference: {deposit.reference||'Not Readable'}</small>
        {(deposit.sourceDescription||deposit.description)&&<details className="bank-memo">
         <summary>Statement Text</summary><p>{deposit.sourceDescription||deposit.description}</p>
        </details>}
       </td>
       <td data-label="Bank Date / Amount">
        {deposit.date}<strong className="bank-deposit-amount">{deposit.currency??'Unconfirmed'} {money(deposit.amountCents)}</strong>
        {previous>0&&<small>Previously Applied {money(previous)}</small>}
       </td>
       <td data-label="Matched Payments">
        {single?<label className="bank-single-payout">
         <input type="checkbox" disabled={disabled} checked={payments.length===1}
          aria-label={`Select Payout ${single.payment.id} For ${deposit.reference}`}
          onChange={e=>onSelect(selectionKey,e.target.checked?JSON.stringify([single.payment.id]):NO_PAYOUTS)}/>
         <span><strong>{single.property}</strong> · {single.monthLabel}
          <small>{money(single.payment.amountCents)} · Payout {single.payment.payoutDate||'Date Unavailable'}</small>
         </span>
        </label>:payments.length?payments.map(({property,payment,monthLabel})=><div key={payment.id}>
         <strong>{property}</strong> · {monthLabel}
         <small>{money(payment.amountCents)} · Payout {payment.payoutDate||'Date Unavailable'}</small>
        </div>):canChoose?'Choose the payouts below.':'No Payment Selected'}
       </td>
       <td data-label="Result">
        <span className={`import-status import-status-${ready?'ready':'skipped'}`}>{skipped?'Skipped':status}</span>
        {(ready||skipped)&&<small>Apply Now {money(payoutTotal(payments))}<br/>Unallocated {money(remainder)}</small>}
        {status.startsWith('No matching')&&<small>Check the payout bundle amount and bank account in the property record.</small>}
       </td>
      </tr>
      {canChoose&&<tr className="bank-payout-editor"><td colSpan={4}>
       <BankPayoutChoice row={row} selected={selected} available={available}
        onSelect={value=>onSelect(selectionKey,value)} disabled={disabled}/>
      </td></tr>}
     </Fragment>;
    })}</tbody>
   </table>
  </div>}
  <BankReviewPager page={current} total={filtered.length} onPage={setPage} label="Platform Deposit Pages"/>
 </section>;
}

function groupLabel(payments:Payout[]){
 const names=[...new Set(payments.map(item=>item.property))].join(', ');
 const first=payments[0];
 return [money(payoutTotal(payments)),first.monthLabel,first.payment.payoutDate,names,
  payments.length>1?`${payments.length} Payouts`:`Row ${payoutRow(first.payment.id)}`].filter(Boolean).join(' · ');
}

function BankPayoutChoice({row,selected,available,onSelect,disabled}:{
 row:PlatformRow; selected:string; available:number; onSelect:(value:string)=>void; disabled:boolean;
}){
 const [query,setQuery]=useState(''),[limit,setLimit]=useState(25);
 const all=row.selectablePayments;
 // Show the actual ready group as checked. An invalid automatic group is only a suggestion.
 const chosen=selected||row.status==='Ready'?row.payments:[];
 const ids=new Set(chosen.map(item=>item.payment.id));
 const selectedTotal=payoutTotal(chosen);
 const remaining=available-selectedTotal;
 const matches=reviewSearch(query);
 const matching=all.filter(({property,monthLabel,payment})=>
  matches(property,monthLabel,payment.payoutDate,money(payment.amountCents),payment.id));
 const matchingIds=new Set(matching.map(item=>item.payment.id));
 const groups=row.candidates.filter(group=>group.payments.some(item=>matchingIds.has(item.payment.id))||matches(group.label));
 const hiddenCount=chosen.filter(item=>!matchingIds.has(item.payment.id)).length;
 const reference=row.deposit.reference;
 function toggle(id:string,checked:boolean){
  const next=new Set(ids);
  if(checked)next.add(id);else next.delete(id);
  onSelect(JSON.stringify(all.filter(item=>next.has(item.payment.id)).map(item=>item.payment.id)));
 }
 return <details className="bank-payout-choice">
  <summary>{row.status==='Ready'?'Change Payouts':'Choose Payouts'} · {all.length} {all.length===1?'Option':'Options'}</summary>
  <div className="bank-choice-tools">
   <label className="bank-match-select">Find Payouts
    <input type="search" value={query} placeholder="Property, month, date or amount"
     aria-label={`Find Payouts For ${reference}`} disabled={disabled} onChange={e=>{setQuery(e.target.value);setLimit(25);}}/>
   </label>
   {row.candidates.some(group=>group.payments.length>1)&&<label className="bank-match-select">Use A Suggested Group
    <select disabled={disabled} aria-label={`Payment Group For ${reference}`} value="" onChange={e=>onSelect(e.target.value)}>
     <option disabled value="">{groups.length?'Choose A Group To Replace Selection':'No Matching Groups'}</option>
     {groups.map(group=><option key={group.id} value={group.id}>{groupLabel(group.payments)}</option>)}
    </select>
   </label>}
  </div>
  <p>Each payout can match one deposit.</p>
  {hiddenCount>0&&<p>{hiddenCount} selected {hiddenCount===1?'payout is':'payouts are'} outside this search.</p>}
  <div className="bank-payout-list">
   {matching.slice(0,limit).map(({property,payment,monthLabel})=>
    <label key={payment.id}>
     <input type="checkbox" disabled={disabled} aria-label={`Select Payout ${payment.id} For ${reference}`}
      checked={ids.has(payment.id)} onChange={e=>toggle(payment.id,e.target.checked)}/>
     <span><strong>{property}</strong> · {monthLabel}
      <small>Payout {payment.payoutDate||'Date Unavailable'} · Row {payoutRow(payment.id)}</small>
     </span>
     <strong>{money(payment.amountCents)}</strong>
    </label>)}
   {!matching.length&&<p>No payouts match this search.</p>}
   {matching.length>limit&&<button type="button" className="import-button import-button-secondary" disabled={disabled}
    onClick={()=>setLimit(previous=>previous+25)}>Show 25 More Payouts</button>}
  </div>
  <div className="bank-payout-totals" role="status" data-over={remaining<0}>
   <span>Available {money(available)}</span><span>{ids.size} Selected · {money(selectedTotal)}</span>
   <strong>{remaining<0?'Over By':'Unallocated'} {money(Math.abs(remaining))}</strong>
  </div>
 </details>;
}
