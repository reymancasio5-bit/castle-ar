import {validSourceAccount} from './bank-account';
import {useState} from 'react';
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
export function BankSourceSummary({deposits,excluded,ready,needsDetails,hasPriorPeriods}:{deposits:BankDeposit[];excluded:BankImportExclusion[];ready:number;needsDetails:number;hasPriorPeriods?:boolean}){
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
  <p>File totals include repeated exports. Saving skips duplicate and excluded rows.</p>
  <div className="bank-currency-totals">{[...totals].map(([currency,amount])=><div key={currency}>
   <strong>{currency}</strong>
   <span>Deposits {money(amount.parsed)}</span>
   <span>Excluded {money(amount.excluded)}{amount.unknown>0?` · ${amount.unknown} unreadable amount${amount.unknown===1?'':'s'}`:''}</span>
  </div>)}</div>
 </section>;
}
export function BankExcludedCredits({rows,onReviewOwner,disabled}:{rows:BankImportExclusion[];onReviewOwner:(index:number)=>void;disabled:boolean}){
 const [page,setPage]=useState(0),current=Math.min(page,Math.max(0,Math.ceil(rows.length/BANK_REVIEW_PAGE_SIZE)-1));
 if(!rows.length)return null;
 return <details className="bank-excluded-credits"><summary>Excluded Credits And Rows ({rows.length})</summary><p>Outgoing payments are skipped. Only review a credit as an owner payment if you can confirm the sender and the original bank reference.</p><div className="bank-exclusion-list">{rows.slice(current*BANK_REVIEW_PAGE_SIZE,(current+1)*BANK_REVIEW_PAGE_SIZE).map((row,index)=><article key={`${current}-${index}`} className="bank-exclusion-card"><header><strong>{row.amountCents===null?'Unreadable Amount':`${row.currency??'Unconfirmed Currency'} ${money(row.amountCents)}`}</strong><span>{row.date||'Date Unavailable'}</span></header><p>{row.description||'Description Unavailable'}</p><small>{row.source}{row.sheet?` / ${row.sheet}`:''}{row.sourceRow?` · Row ${row.sourceRow}`:''}</small><p className="bank-exclusion-reason">{row.reason}</p>{row.reviewable&&<button className="import-button import-button-secondary" disabled={disabled||!row.date||!row.currency||!validSourceAccount(row.account??'',row.accountIdentity)} onClick={()=>onReviewOwner(current*BANK_REVIEW_PAGE_SIZE+index)}>Review As Owner Payment</button>}</article>)}</div><BankReviewPager page={current} total={rows.length} onPage={setPage} label="Excluded Credits Pages"/></details>;
}
export function BankPlatformMatches({rows,selections,onSelect,disabled}:{rows:ReturnType<typeof matchStatement>['rows'];selections:Record<string,string>;onSelect:(key:string,value:string)=>void;disabled:boolean}){
 const [page,setPage]=useState(0),current=Math.min(page,Math.max(0,Math.ceil(rows.length/BANK_REVIEW_PAGE_SIZE)-1));
 if(!rows.length)return null;
 return <section aria-labelledby="bank-platform-title"><div className="import-section-heading"><h3 id="bank-platform-title">Platform Deposits</h3><span>{rows.length} {rows.length===1?'Deposit':'Deposits'}</span></div><div className="import-table-scroll bank-platform-scroll" role="region" aria-label="Platform Deposit Matches" tabIndex={0}><table className="import-table bank-platform-table"><thead><tr><th>Statement / Account</th><th>Bank Date / Amount</th><th>Matched Payments</th><th>Result</th></tr></thead><tbody>{rows.slice(current*BANK_REVIEW_PAGE_SIZE,(current+1)*BANK_REVIEW_PAGE_SIZE).map((row,index)=><tr key={`${current}-${index}`}><td data-label="Statement / Account">{row.deposit.source}<small>{row.deposit.sheet}{row.deposit.sourceRow?` · Row ${row.deposit.sourceRow}`:''}</small><small>Account Ending {row.deposit.account} · {row.deposit.platform??'Airbnb'}</small><small>Reference: {row.deposit.reference||'Not Readable'}</small></td><td data-label="Bank Date / Amount">{row.deposit.date}<strong className="bank-deposit-amount">{row.deposit.currency??'Unconfirmed'} {money(row.deposit.amountCents)}</strong></td><td data-label="Matched Payments">{row.payments.length?row.payments.map(({property,payment,monthLabel})=><div key={payment.id}>{property} ({monthLabel})<small>{money(payment.amountCents)} · Payout {payment.payoutDate||'Date Unavailable'}</small></div>):'No Selected Payment Group'}{row.candidates?.length>0&&(row.selectablePayments.length>1||row.candidates.length>1||row.status.startsWith('Choose')||selections[row.selectionKey])&&<BankPayoutChoice row={row} selected={selections[row.selectionKey]??''} onSelect={value=>onSelect(row.selectionKey,value)} disabled={disabled}/>}</td><td data-label="Result"><span className={`import-status import-status-${row.status==='Ready'?'ready':'skipped'}`}>{row.status}</span></td></tr>)}</tbody></table></div><BankReviewPager page={current} total={rows.length} onPage={setPage} label="Platform Deposit Pages"/></section>;
}
function BankPayoutChoice({row,selected,onSelect,disabled}:{row:ReturnType<typeof matchStatement>['rows'][number];selected:string;onSelect:(value:string)=>void;disabled:boolean}){
 const [query,setQuery]=useState(''),[limit,setLimit]=useState(25);
 const all=row.selectablePayments??[...new Map(row.candidates.flatMap(candidate=>candidate.payments).map(p=>[p.payment.id,p])).values()];
 let selectedIds:string[]=[];try{const value=JSON.parse(selected);if(Array.isArray(value)&&value.every(id=>typeof id==='string'))selectedIds=value;}catch{/* No selection yet. */}
 const needle=query.trim().toLowerCase();
 const matching=all.filter(item=>`${item.property} ${item.monthLabel} ${item.payment.payoutDate} ${(item.payment.amountCents??0)/100} ${item.payment.id}`.toLowerCase().includes(needle));
 const selectedTotal=all.reduce((sum,item)=>sum+(selectedIds.includes(item.payment.id)?item.payment.amountCents??0:0),0);
 const candidates=row.candidates.filter(candidate=>!needle||candidate.label.toLowerCase().includes(needle)).slice(0,50);
 const current=row.candidates.find(candidate=>candidate.id===selected);
 return <div className="bank-payout-choice"><label className="bank-match-select">Find Payouts<input type="search" value={query} placeholder="Property, date, or amount" aria-label={`Find Payouts For ${row.deposit.reference}`} disabled={disabled} onChange={e=>{setQuery(e.target.value);setLimit(25);}}/></label><label className="bank-match-select">Payment Group<select disabled={disabled} aria-label={`Payment Group For ${row.deposit.reference||row.selectionKey}`} value={selected} onChange={e=>onSelect(e.target.value)}><option value="">Choose A Matching Group</option>{selected&&!candidates.some(candidate=>candidate.id===selected)&&<option value={selected}>{current?.label??`Selected ${selectedIds.length} Payment Rows`}</option>}{candidates.map(candidate=><option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}</select></label><details className="bank-individual-payouts"><summary>Select Individual Payouts</summary><p>Select the payment rows belonging to this bank deposit. A row cannot belong to two deposits.</p>{matching.slice(0,limit).map(({property,payment,monthLabel})=><label key={payment.id}><input type="checkbox" disabled={disabled} aria-label={`Select Payout ${payment.id} For ${row.deposit.reference}`} checked={selectedIds.includes(payment.id)} onChange={e=>{const ids=new Set(selectedIds);if(e.target.checked)ids.add(payment.id);else ids.delete(payment.id);onSelect(JSON.stringify(all.filter(item=>ids.has(item.payment.id)).map(item=>item.payment.id)));}}/><span>{property} ({monthLabel})<small>{money(payment.amountCents)} · {payment.payoutDate||'Payout Date Unavailable'} · Row {payment.id.split(':').at(-1)}</small></span></label>)}{matching.length>limit&&<button type="button" className="import-button import-button-secondary" disabled={disabled} onClick={()=>setLimit(previous=>previous+25)}>Show 25 More Payouts</button>}<p role="status">{selectedIds.length} Rows Selected · {money(selectedTotal)} Of {money(row.deposit.amountCents)}</p></details></div>;
}
