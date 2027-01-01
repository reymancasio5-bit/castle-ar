import type {PreparedBankSheet} from './bank-ai.ts';
import type {BankDeposit} from './bank-statement.ts';
import type {Snapshot} from './types.ts';
import {snapshotAccountDirectory,validSourceAccount} from './bank-account.ts';
import {bankMappingCurrency,bankSheetAccount} from './bank-spreadsheet.ts';

// The checking export omits the account and currency. Reuse only a previously
// saved source of this same family, never the digits in "Checking (6)".
const family=(source:string,sheet?:string)=>/^US bank transaction[ _-].*\.xlsx$/i.test(source)&&/^Checking(?: \(\d+\))?$/i.test(sheet??'');
const evidence=(description?:string)=>/^(?:zelle from .+ on \d{1,2}\/\d{1,2} ref\s*#|airbnb\s+\d+\s+airbnb\b)/i.test(description?.replace(/\s+/g,' ').trim()??'');

export function isCheckingExport(draft:PreparedBankSheet){
 if(draft.excluded||draft.issue||draft.debitsOnly||draft.method!=='automatic'||!family(draft.source,draft.sheet.name))return false;
 const {sheet,mapping}=draft;
 if(mapping.account!==undefined||bankSheetAccount(sheet,mapping).found||bankMappingCurrency(sheet,mapping))return false;
 const fields=sheet.rows[mapping.headerRow].map(c=>String(c.value??'').toUpperCase().trim());
 return fields.join('|')==='DATE|DESCRIPTION|AMOUNT|CHECK #|STATUS'&&
  sheet.rows.slice(mapping.headerRow+1).some(row=>evidence(String(row[mapping.description]?.value??'')));
}

export function checkingSource(drafts:PreparedBankSheet[],pdf:BankDeposit[],snapshot?:Snapshot){
 const matching=drafts.filter(isCheckingExport);
 if(!matching.length)return;
 const prior=[...(snapshot?.ownerTransfers??[]),...(snapshot?.bankReceipts??[])]
  .filter(r=>family(r.source,r.sheet)&&evidence(r.description));
 const current=pdf.filter(r=>evidence(r.sourceDescription));
 const configured=matching.filter(d=>d.account&&d.currency).map(d=>({
  account:d.account.replace(/\D/g,'').slice(-4),accountIdentity:d.account.replace(/\D/g,''),currency:d.currency
 }));
 const directory=snapshotAccountDirectory(snapshot??{months:[]},[...pdf,...configured]);
 const sources=[...prior,...current,...configured];
 if(!sources.length||sources.some(r=>r.currency!=='USD'||!validSourceAccount(r.account,r.accountIdentity)||directory.ambiguous(r.account,r.accountIdentity)))return;
 const ids=new Set(sources.map(r=>directory.resolve(r.account,r.accountIdentity)));
 if(ids.size!==1)return;
 const account=sources[0].account;
 if(directory.ambiguous(account,account))return;
 const missing=matching.filter(r=>!r.account&&!r.currency);
 if(!missing.length)return;
 return {account,remembered:prior.length>0,count:missing.length,
  drafts:drafts.map(d=>missing.includes(d)?{...d,account,currency:'USD' as const}:d)};
}
