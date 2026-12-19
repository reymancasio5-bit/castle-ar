import {CircleAlert, CircleCheck, CircleMinus} from 'lucide-react';
import type {PreparedBankSheet} from './bank-ai';
import {bankMappingCurrency,bankSheetAccount} from './bank-spreadsheet';

const validAccount = (value:string) => /^\d[\d -]*$/.test(value.trim()) && /^\d{4,34}$/.test(value.replace(/\D/g,''));

export function bankDraftReady(draft:PreparedBankSheet){
 if(draft.excluded)return true;
 return !draft.issue&&!!draft.currency&&(draft.mapping.account!==undefined||validAccount(draft.account));
}
export type SourceDetails = {currency?:'CAD'|'USD';account?:string};
export function BankSourceFields({source,needsAccount,needsCurrency,account='',currency,invalidAccount,onChange}:SourceDetails & {
 source:string; needsAccount:boolean; needsCurrency:boolean; invalidAccount?:boolean; onChange:(patch:SourceDetails)=>void;
}){
 if(!needsAccount&&!needsCurrency)return null;
 const invalid=!!account&&(invalidAccount??!validAccount(account));
 return <div className="bank-mapping-fields">
  {needsAccount&&<label>Bank Account Number
   <input required value={account} inputMode="numeric" autoComplete="off" aria-invalid={invalid} placeholder="Enter the last 4 digits or full account number" onChange={e=>onChange({account:e.target.value})}/>
   <small>{invalid?'Check the account digits against the statement.':'Use the last four digits or the full number.'}</small>
  </label>}
  {needsCurrency&&<label>Currency
   <select required aria-label={`Currency For ${source}`} value={currency??''} onChange={e=>onChange({currency:e.target.value==='CAD'||e.target.value==='USD'?e.target.value:undefined})}>
    <option value="">Choose Source Currency</option><option value="CAD">CAD — Canadian Dollar</option><option value="USD">USD — US Dollar</option>
   </select>
   <small>Choose the currency of the bank account.</small>
  </label>}
 </div>;
}

export default function BankSpreadsheetMapping({drafts,onChange,onRetry,disabled}:{drafts:PreparedBankSheet[];onChange:(drafts:PreparedBankSheet[])=>void;onRetry?:()=>void;disabled:boolean}) {
 const update=(index:number,patch:Partial<PreparedBankSheet>)=>onChange(drafts.map((draft,i)=>i===index?{...draft,...patch}:draft));
 // Keep sheets with editable source fields in place as their validation state changes.
 const worksheets=drafts.map((draft,index)=>{
  const headings=draft.sheet.rows[draft.mapping.headerRow]??[];
  const sourceCurrency=bankMappingCurrency(draft.sheet,draft.mapping);
  const sourceAccount=bankSheetAccount(draft.sheet,draft.mapping);
  const needsAccount=draft.mapping.account===undefined&&sourceAccount.account.length<4;
  const ready=bankDraftReady(draft);
  const Status=draft.excluded?CircleMinus:ready?CircleCheck:CircleAlert;
  const card=<fieldset key={index} disabled={disabled} className="bank-mapping-sheet"><legend>{draft.source} / {draft.sheet.name}</legend>
   <div className="bank-sheet-heading">
    <strong className="bank-sheet-state" data-state={draft.excluded?'excluded':ready?'ready':'attention'}>
     <Status size={15} aria-hidden="true"/>{draft.excluded?'Excluded':draft.issue?'Check Worksheet':ready?'Ready':'Confirm Details'}
    </strong>
    <label className="bank-exclude-sheet"><input type="checkbox" checked={!!draft.excluded} onChange={e=>update(index,{excluded:e.target.checked})}/> Exclude This Worksheet</label>
   </div>
   {draft.excluded?<p>This worksheet will be skipped.</p>:draft.issue?
    <p role="alert" className="import-inline-error">{draft.issue} Retry, replace the file or exclude this worksheet.</p>:
    <>
     <p className="bank-file-recognition">Incoming amounts from {String(headings[draft.mapping.amount]?.value??'the detected amount column')}{sourceCurrency?` · ${sourceCurrency}`:''}. Outgoing payments are excluded.</p>
     <BankSourceFields source={draft.sheet.name} needsAccount={needsAccount} needsCurrency={!sourceCurrency} account={draft.account} currency={draft.currency} onChange={patch=>update(index,patch)}/>
    </>}
   <details className="bank-column-details"><summary>View Source Rows</summary>
    <div className="import-table-scroll bank-source-preview" role="region" aria-label={`Source Preview For ${draft.sheet.name}`} tabIndex={0}><table className="import-table"><thead><tr><th>Source Row</th>{headings.map((heading,column)=><th key={column}>{String(heading.value??`Column ${column+1}`)}</th>)}</tr></thead><tbody>{draft.sheet.rows.slice(draft.mapping.headerRow+1,draft.mapping.headerRow+6).map((row,r)=><tr key={r}><th scope="row">{draft.mapping.headerRow+r+2}</th>{headings.map((_,column)=><td key={column}>{row[column]?.formatted??String(row[column]?.value??'')}</td>)}</tr>)}</tbody></table></div>
   </details>
  </fieldset>;
  return {card,automatic:!draft.issue&&!needsAccount&&!!sourceCurrency&&ready};
 });
 const automatic=worksheets.filter(sheet=>sheet.automatic);
 return <section className="bank-mapping import-step-content" aria-labelledby="bank-preparation-title">
 <h3 id="bank-preparation-title" className={worksheets.length===automatic.length?'sr-only':undefined}>Bank Worksheets</h3>
 {worksheets.filter(sheet=>!sheet.automatic).map(sheet=>sheet.card)}
 {drafts.some(d=>d.issue&&!d.excluded)&&onRetry&&<button className="import-button import-button-secondary" disabled={disabled} onClick={onRetry}>Retry Reading</button>}
 {automatic.length>0&&<details className="bank-recognized-sheets">
  <summary>View {automatic.length} Recognized {automatic.length===1?'Worksheet':'Worksheets'}</summary>
  {automatic.map(sheet=>sheet.card)}
 </details>}
 </section>;
}
