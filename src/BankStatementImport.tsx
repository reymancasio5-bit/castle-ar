import {useEffect,useMemo,useRef,useState} from 'react';
import {FileText,Landmark,ShieldCheck,Upload} from 'lucide-react';
import ImportSteps from './ImportSteps';
import {useExiting} from './Presence';
import type {Change,Month,Snapshot,OwnerTransfer,PropertyOwner} from './types';
import {mergeOwnerSuggestion} from './statement-target';
import {mapMonthlyDeposits,sameStatements,type MonthlyStatement,type ReadMonthlyStatements} from './monthly-statements';
import {checkingSource} from './checking-source';
import {matchStatement,parseStatement,type BankDeposit,type BankImportExclusion,type BankImportResult} from './bank-statement';
import {money,netBalance} from './domain';
import {matchOwnerDeposits,applyOwnerChange,ownerDepositSkipped,ownerBankNames,ownerKey,firstReportingMonth,parsePriorPeriods,type PriorPeriodDraft} from './owners';
import OwnerPaymentReview,{allocationDraft,parseAllocations} from './OwnerPaymentReview';
import {BankImportReviewRequired,prepareFreshBankImport,remapBankAllocationDrafts} from './import-save.ts';
import {runProgress,type ReportProgress} from './operation-progress';
import {useBackgroundForm} from './BackgroundWork';
import FormWindowControls from './FormWindowControls';
import BankSpreadsheetMapping,{BankSourceFields,bankDraftReady,type SourceDetails} from './BankSpreadsheetMapping';
import {prepareBankSheet,type PreparedBankSheet,type BankMappingAssistant} from './bank-ai';
import {detectBankColumns,parseBankSpreadsheet,bankMappingCurrency} from './bank-spreadsheet';
import {BankSourceSummary,BankExcludedCredits,BankPlatformMatches,BankReviewPager,BankResultFilter,BANK_REVIEW_PAGE_SIZE,DepositSearch,NO_PAYOUTS,payoutSkipped} from './BankImportReview';
import {depositSearch} from './bank-review-search';
import {validSourceAccount,sameBankReference} from './bank-account';
import './import.css';
import './bank-statement.css';
import './bank-review.css';

type FileFailure={source:string;message:string;excluded:boolean};
function lookupIssue(error:unknown,enteredCode=false){
 const code=error&&typeof error==='object'&&'code' in error?error.code:undefined;
 if(code==='STATEMENT_ACCESS_REQUIRED'&&enteredCode)return 'CODE_REJECTED';
 if(code==='STATEMENT_ACCESS_REQUIRED'||code==='BAD_REQUEST'||code==='AIRTABLE_UNAVAILABLE')return code;
 return 'NETWORK';
}
const emptyResult=():BankImportResult=>({deposits:[],warnings:[],excluded:[]});
export default function BankStatementImport({month:initialMonth,onClose,onApply,supported,initialFile,initialOwnerTransfer,snapshot:initialSnapshot,ask,monthlyStatements}:{ask?:BankMappingAssistant;monthlyStatements?:ReadMonthlyStatements;snapshot?:Snapshot;initialFile?:File;initialOwnerTransfer?:OwnerTransfer;month:Month;onClose:()=>void;onApply:(changes:Change[],prepare?:(latest:Snapshot)=>Change[])=>Promise<void>;supported:boolean}){
 const exiting=useExiting();
 const [dragging,setDragging]=useState(false),[fileLabel,setFileLabel]=useState('');
 const [snapshot,setReviewSnapshot]=useState(initialSnapshot);
 const month=snapshot?.months.find(m=>m.id===initialMonth.id)??initialMonth;
 const dialog=useRef<HTMLDialogElement>(null),input=useRef<HTMLInputElement>(null);
 const reviewPane=useRef<HTMLDivElement>(null);
 const [deposits,setDeposits]=useState<BankDeposit[]>([]),[warnings,setWarnings]=useState<string[]>([]),[excluded,setExcluded]=useState<BankImportExclusion[]>([]);
 const [sheetDrafts,setSheetDrafts]=useState<PreparedBankSheet[]>([]),[pdfResult,setPdfResult]=useState<BankImportResult>(emptyResult);
 const [statements,setStatements]=useState<MonthlyStatement[]>();
 const [lookupFailure,setLookupFailure]=useState<ReturnType<typeof lookupIssue>>();
 const [retrying,setRetrying]=useState(false),[heldDrafts,setHeldDrafts]=useState<number[]>([]);
 const accessCode=useRef<HTMLInputElement>(null);
 const needsCode=lookupFailure==='STATEMENT_ACCESS_REQUIRED'||lookupFailure==='CODE_REJECTED';
 const checking=useMemo(()=>checkingSource(sheetDrafts,pdfResult.deposits,snapshot),[sheetDrafts,pdfResult,snapshot]);
 const [sourceDetails,setSourceDetails]=useState<Record<string,SourceDetails>>({}),[fileFailures,setFileFailures]=useState<FileFailure[]>([]);
 const [error,setError]=useState(''),[reading,setBusy]=useState(false),[saving,setSaving]=useState(false),[reviewed,setReviewed]=useState(false);
 const busy=reading||retrying;
 const [selections,setSelections]=useState<Record<string,string>>({}),[ownerPage,setOwnerPage]=useState(0);
 const [ownerQuery,setOwnerQuery]=useState('');
 const [ownerFilter,setOwnerFilter]=useState('');
 const [reviewKey,setReviewKey]=useState(0);
 const [reviewLinks,setReviewLinks]=useState(false);
 const background=useBackgroundForm('Import Bank Statement',busy||saving,saving);
 const protectedBackend=supported&&snapshot?.bankReceiptSchema===1&&Array.isArray(snapshot.bankReceipts);
 useEffect(()=>{const el=dialog.current;if(background.minimized)el?.close();else if(el&&!el.open)el.showModal();},[background.minimized]);
 const [allocations,setAllocations]=useState<Record<number,Record<string,string>>>({}),[skipped,setSkipped]=useState<Record<number,boolean>>({});
 const [priorPeriods,setPriorPeriods]=useState<Record<number,PriorPeriodDraft[]>>({});
 const firstMonth=useMemo(()=>firstReportingMonth(snapshot?.months??[]),[snapshot]);
 const [depositEdits,setDepositEdits]=useState<Record<number,{ownerName:string;reference:string}>>({});
 const [confirmedSenders,setConfirmedSenders]=useState<number[]>([]);
 const pdfSources=useMemo(()=>[...new Set([...pdfResult.deposits,...(pdfResult.excluded??[])].map(row=>row.source))].map(source=>{
  const rows=[...pdfResult.deposits,...(pdfResult.excluded??[])].filter(row=>row.source===source);
  return {source,needsCurrency:rows.some(row=>!row.currency),needsAccount:rows.some(row=>!validSourceAccount(row.account??'',row.accountIdentity))};
 }),[pdfResult]);
 const withSourceDetails=<T extends BankDeposit|BankImportExclusion>(row:T):T=>{
  const detail=sourceDetails[row.source];if(!detail)return row;
  const accountIdentity=detail.account?.replace(/\D/g,'');
  return {...row,...(!row.currency&&detail.currency?{currency:detail.currency}:{}),...((!validSourceAccount(row.account??'',row.accountIdentity))&&accountIdentity&&/^\d{4,34}$/.test(accountIdentity)&&(!row.account||accountIdentity.endsWith(row.account))?{accountIdentity,account:accountIdentity.slice(-4)}:{})};
 };
 const reviewDeposits=useMemo(()=>{
  let index=0;
  const rows=deposits.map(item=>{
   const deposit=withSourceDetails(item);
   if(deposit.kind!=='owner')return deposit;
   const edit=depositEdits[index++];
   return {...deposit,...edit,reference:deposit.reference||edit?.reference||''};
  });
  const bankOwners=rows.filter(r=>r.kind==='owner');
  const confirmed=new Set(confirmedSenders.map(i=>bankOwners[i]));
  return snapshot&&monthlyStatements&&!initialOwnerTransfer?mapMonthlyDeposits(rows,month,snapshot,statements,confirmed):rows;
 },[deposits,depositEdits,sourceDetails,month,snapshot,statements,monthlyStatements,initialOwnerTransfer,confirmedSenders]);
 const reviewExcluded=useMemo(()=>excluded.map(withSourceDetails),[excluded,sourceDetails]);
 const originalOwnerDeposits=useMemo(()=>deposits.filter(deposit=>deposit.kind==='owner'),[deposits]);
 const ownerRows=useMemo(()=>matchOwnerDeposits(reviewDeposits,month,snapshot?.owners??[],snapshot?.ownerTransfers??[],snapshot?.ownerAllocationSchema===1?snapshot.months:[month],snapshot?.bankReceipts??[]),[reviewDeposits,month,snapshot]);
 const result=useMemo(()=>matchStatement(reviewDeposits,month,{receipts:snapshot?.bankReceipts??[],months:snapshot?.months??[month],ownerTransfers:snapshot?.ownerTransfers??[],selections,selectedMonthOnly:true}),[reviewDeposits,month,snapshot,selections]);
 const ownerReview=useMemo(()=>{
  const changes:Change[]=[],errors:Record<number,string>={},notes:Record<number,string>={},applied:Record<number,number>={};
  const profiles=new Map<string,PropertyOwner>();
  // Only these arrays are mutated by an allocation preview; avoid copying unrelated workspace data.
  const working=snapshot?{...snapshot,owners:[...(snapshot.owners??[])],months:snapshot.months.map(m=>({...m,properties:m.properties.map(p=>({...p,payments:[...p.payments]}))})),ownerTransfers:[...(snapshot.ownerTransfers??[])]}:null;
  ownerRows.forEach((row,index)=>{
   if(row.recordedPaymentId||ownerDepositSkipped(row,skipped[index]))return;
   try{
    if(!working||working.ownerSchema!==1)throw new Error('Update the Apps Script deployment to record owner payments, or skip this deposit.');
    if(!validSourceAccount(row.deposit.account,row.deposit.accountIdentity)||!row.deposit.currency)throw new Error('Confirm the source account and currency before allocating this deposit.');
    if(!row.owner)throw new Error('Choose a configured statement name, or add the owner and property mapping in Property Owners.');
    if(!row.deposit.reference)throw new Error('Enter the authentic transaction reference from the bank details. If it is absent, obtain a detailed export or skip this deposit.');
    if(!row.properties.length&&(!row.owner.propertyNames.length||working.ownerPriorPeriodSchema!==1))throw new Error('Map this owner to an AR property, then import again.');
    const monthly=parseAllocations(allocations[index]??allocationDraft(row)).map(a=>{
     const target=row.properties.find(p=>p.id===a.propertyId);
     if(!target)throw new Error('Choose a mapped property and month.');
     return {...a,...(working.ownerAllocationSchema===1?{monthId:target.monthId}:{})};
    });
    const split=[...monthly,...parsePriorPeriods(priorPeriods[index]??[])];
    if(!split.length)throw new Error('Choose the property amounts for this deposit, or skip it for now.');
    const applyNow=split.reduce((sum,a)=>sum+a.amountCents,0);
    if(applyNow>row.remainingCents)throw new Error('Allocated amounts cannot exceed the available receipt balance.');
    if((row.existingTransferId||applyNow<row.deposit.amountCents)&&working.ownerReceiptSchema!==1)throw new Error('Update the Apps Script deployment to save partial owner allocations and retain the remaining credit.');
    if(row.suggestion){
     if(row.suggestion.alias&&working.ownerBankNamesSchema!==1)throw new Error('This connection cannot add another statement name. Review the owner or skip this deposit.');
     const matched=row.split??(row.target?[row.target]:[]);
     if(!matched.length||split.length!==matched.length||matched.some(p=>!split.some(a=>a.propertyId===p.id)))throw new Error('A proposed owner link can only be saved with its matched property and month.');
     if(row.split&&row.allocations.some(a=>!split.some(s=>s.propertyId===a.propertyId&&s.amountCents===a.amountCents)))throw new Error('Confirm all statement amounts together or skip the split deposit.');
     const merged=mergeOwnerSuggestion(profiles.get(row.owner.id),row.suggestion.profile);
     applyOwnerChange(working,{kind:'saveOwner',owner:merged});
     profiles.set(merged.id,merged);
    }
    const change:Change={kind:'importOwnerTransfer',ownerId:row.owner.id,monthId:row.target && monthly.some(a=>a.propertyId===row.target?.id) ? row.target.monthId : month.id,account:row.deposit.account,accountIdentity:row.deposit.accountIdentity,currency:row.deposit.currency,date:row.deposit.date,reference:row.deposit.reference,source:row.deposit.source,description:row.deposit.sourceDescription??row.deposit.description,sheet:row.deposit.sheet,sourceRow:row.deposit.sourceRow,bankName:row.deposit.ownerName??'',amountCents:row.deposit.amountCents,allocations:split,...(row.existingTransferId?{transferId:row.existingTransferId,priorAllocatedCents:row.previouslyAllocatedCents}:{})};
    applyOwnerChange(working,change);changes.push(change);applied[index]=applyNow;
    notes[index]=working.ownerTransfers?.find(t=>sameBankReference(t,row.deposit))?.note??'';
   }catch(error){errors[index]=error instanceof Error?error.message:'Review this payment.';}
  });
  // One-click amounts can use the balances after valid drafts even when a blank split
  // still prevents the final "After Import" preview.
  const openBalances=working?Object.fromEntries(working.months.flatMap(m=>m.properties.map(p=>[p.id,netBalance(p)]))):undefined;
  return {changes,profiles:[...profiles.values()],errors,notes,applied,openBalances,balancePreview:Object.keys(errors).length===0?openBalances:null};
 },[ownerRows,allocations,priorPeriods,skipped,snapshot,month.id]);
 const changes:Change[]=[...ownerReview.profiles.map(owner=>({kind:'saveOwner' as const,owner})),...result.changes,...ownerReview.changes];
 const recorded=ownerRows.filter(row=>row.recordedPaymentId).length;
 const hasReportingMonth=originalOwnerDeposits.some(d=>d.serviceMonth&&d.statementTarget);
 const matchedStatements=ownerRows.filter((row,i)=>row.deposit.statementTarget?.airtable&&ownerReview.notes[i]).length;
 const invalidPdfAccount=(source:string)=>{
  const account=sourceDetails[source]?.account??'',identity=account.replace(/\D/g,'');
  return !/^\d[\d -]*$/.test(account)||!/^\d{4,34}$/.test(identity)||
   [...pdfResult.deposits,...(pdfResult.excluded??[])].some(item=>item.source===source&&!!item.account&&!identity.endsWith(item.account));
 };
 const missingPdfDetails=pdfSources.some(row=>row.needsCurrency&&!sourceDetails[row.source]?.currency||row.needsAccount&&invalidPdfAccount(row.source));
 const needsSuffixBackend=snapshot?.bankAccountSuffixSchema!==1&&changes.some(change=>change.kind==='importOwnerTransfer'?change.accountIdentity?.length===4:change.kind==='reconcileBank'&&change.receipt.accountIdentity.length===4);
 const unreadable=fileFailures.some(file=>!file.excluded);
 const hasUnresolved=Object.keys(ownerReview.errors).length>0||unreadable||missingPdfDetails;
 const rowCount=result.changes.length+ownerReview.changes.reduce((sum,c)=>sum+(c.kind==='importOwnerTransfer'?c.allocations.length:0),0);
 const hasPriorPeriods=ownerReview.changes.some(c=>c.kind==='importOwnerTransfer'&&c.allocations.some(a=>a.priorPeriod!==undefined));
 const ownerStates=useMemo(()=>ownerRows.map((row,index)=>ownerReview.notes[index]?'Ready':row.recordedPaymentId||row.status.startsWith('Already imported')?'Already Recorded Or Repeated':
   skipped[index]===true?'Skipped':row.deposit.possibleStatements&&!row.duplicate?'Confirm Sender':'To Review'),[ownerRows,ownerReview,skipped]);
 const needsDetails=ownerStates.filter(status=>status==='To Review'||status==='Confirm Sender').length+
  result.rows.filter(row=>row.status!=='Ready'&&!payoutSkipped(row,selections[row.selectionKey])&&!/already|duplicate|fully allocated/i.test(row.status)).length;
 // Search the original statement so editing a sender cannot hide its active input.
 const sourceOwnerNames=useMemo(()=>{
  const names=new Map<string,string>();
  for(const owner of snapshot?.owners??[]){
   const text=[owner.name,...owner.propertyNames].join(' ');
   for(const name of ownerBankNames(owner.bankName))names.set(ownerKey(name),text);
  }
  return names;
 },[snapshot?.owners]);
 const filteredOwners=useMemo(()=>{
  const matches=depositSearch(ownerQuery);
  return ownerRows.map((row,index)=>({row,index})).filter(({index})=>{
   if(ownerFilter&&ownerFilter!==ownerStates[index])return false;
   const source=originalOwnerDeposits[index];
   const row=ownerRows[index];
   return !ownerQuery||matches(source,sourceOwnerNames.get(ownerKey(source.ownerName??'')),row.target?.name,row.target?.monthLabel,
     row.deposit.statementTarget?.property,row.savedAllocations?.map(a=>a.propertyName+' '+a.period).join(' '));
  });
 },[ownerQuery,ownerRows,originalOwnerDeposits,sourceOwnerNames,ownerFilter,ownerStates]);
 const currentOwnerPage=Math.min(ownerPage,Math.max(0,Math.ceil(filteredOwners.length/BANK_REVIEW_PAGE_SIZE)-1));
 const statementNames=useMemo(()=>(snapshot?.owners??[]).flatMap(owner=>ownerBankNames(owner.bankName)),[snapshot?.owners]);
 useEffect(()=>{const el=dialog.current;el?.showModal();return()=>el?.close();},[]);
 function resetReviewSearches(){
  setReviewLinks(false);
  setOwnerPage(0);setOwnerQuery('');setOwnerFilter('');
  // Reset nested payout and property searches, including pagers, without clearing owner drafts.
  setReviewKey(key=>key+1);
 }
 function resetChoices(){setAllocations({});setPriorPeriods({});setSkipped({});setDepositEdits({});setSelections({});setConfirmedSenders([]);setHeldDrafts([]);resetReviewSearches();}
 async function files(files:FileList|File[]|null){
  if(!files?.length||busy||saving)return;
  await runProgress(`Reading ${files.length} Bank File${files.length===1?'':'s'}`,report=>readFiles(files,report)).catch(()=>{});
 }
 async function readFiles(files:FileList|File[],report:ReportProgress){
  setBusy(true);setError('');setFileLabel('');setReviewed(false);setDeposits([]);setWarnings([]);setExcluded([]);resetChoices();
  setSheetDrafts([]);setPdfResult(emptyResult());setSourceDetails({});setFileFailures([]);setLookupFailure(undefined);setStatements(undefined);
  try{
   if(files.length>25||Array.from(files).reduce((n,f)=>n+f.size,0)>50*1024*1024)throw new Error('Choose up to 25 bank files, totaling no more than 50 MB.');
   const pdf:BankImportResult=emptyResult(),drafts:PreparedBankSheet[]=[],failures:FileFailure[]=[];
   const list=Array.from(files),nameCounts=new Map<string,number>();for(const file of list)nameCounts.set(file.name,(nameCounts.get(file.name)??0)+1);
   for(const [index,file] of list.entries()){
    const source=nameCounts.get(file.name)!>1?`${file.name} [File ${index+1}]`:file.name;
    const fileProgress:ReportProgress=progress=>report({...progress,label:`File ${index+1} Of ${files.length}: ${source} · ${progress.label}`});
    try{
     if(/\.pdf$/i.test(file.name)){
      const {extractStatementText}=await import('./bank-pdf');
      const parsed=parseStatement(await extractStatementText(file,fileProgress),source);
      pdf.deposits.push(...parsed.deposits);pdf.warnings.push(...parsed.warnings);pdf.excluded!.push(...(parsed.excluded??[]));
     }else if(/\.(xlsx|xls|csv)$/i.test(file.name)){
      const {readSpreadsheet}=await import('./excel');
      for(const sheet of await readSpreadsheet(file,fileProgress)){
       if(!sheet.error&&!sheet.rows.some(row=>row.some(cell=>cell.value!=null&&String(cell.value).trim()||cell.formula||cell.error)))continue;
       try{drafts.push(await prepareBankSheet(sheet,source,month,ask,label=>fileProgress({label})));}
       catch(error){const mapping=detectBankColumns(sheet);drafts.push({source,sheet,mapping,account:'',currency:bankMappingCurrency(sheet,mapping),method:'automatic',note:'',issue:error instanceof Error?error.message:'This worksheet could not be interpreted.'});}
      }
     }else throw new Error('Choose a PDF bank statement or an Excel/CSV transaction export.');
    }catch(error){failures.push({source,message:error instanceof Error?error.message:'Could not read this bank file.',excluded:false});}
   }
   if(monthlyStatements&&(drafts.length||pdf.deposits.length)){
    report({label:'Checking Airtable Statements For '+month.label});
    try{setStatements(await monthlyStatements(month.month));}
    catch(e){setLookupFailure(lookupIssue(e));}
   }
   const reuse=checkingSource(drafts,pdf.deposits,snapshot);
   if(reuse?.remembered){
    drafts.splice(0,drafts.length,...reuse.drafts);
    pdf.warnings.push('Reused the saved US checking source ending in '+reuse.account+' (USD) for '+reuse.count+' worksheets. You can edit the source details above.');
   }
   setFileLabel(list.length===1?list[0].name:`${list.length} Files Selected`);
   setPdfResult(pdf);setSheetDrafts(drafts);setFileFailures(failures);
   if(drafts.every(bankDraftReady)){
    const prepared=parseDrafts(drafts,pdf);setDeposits(prepared.deposits);setWarnings(prepared.warnings);setExcluded(prepared.excluded??[]);setReviewed(true);
   }
  }catch(e){setError(e instanceof Error?e.message:'Could not read the statement.');throw e;}finally{setBusy(false);if(input.current)input.current.value='';}
 }
 useEffect(()=>{if(initialFile)void files([initialFile]);},[initialFile]);
 useEffect(()=>{
  if(!initialOwnerTransfer)return;
  const receipt=initialOwnerTransfer;
  setFileLabel(receipt.source||'Owner Receipt');
  setDeposits([{kind:'owner',ownerName:receipt.bankName,account:receipt.account,accountIdentity:receipt.accountIdentity,currency:receipt.currency,date:receipt.date,reference:receipt.reference,source:receipt.source,amountCents:receipt.amountCents,description:receipt.description,sourceDescription:receipt.description,sheet:receipt.sheet,sourceRow:receipt.sourceRow}]);
  setWarnings([]);setExcluded([]);setSheetDrafts([]);setPdfResult(emptyResult());setFileFailures([]);setSourceDetails({});resetChoices();setSkipped({0:false});setReviewed(true);setError('');
 },[initialOwnerTransfer]);
 function parseDrafts(drafts:PreparedBankSheet[],base:BankImportResult):BankImportResult{
  const all=[...base.deposits],notes=[...base.warnings],excluded=[...(base.excluded??[])];
  for(const draft of drafts){
   if(draft.excluded){notes.push(`${draft.source} / ${draft.sheet.name}: Excluded by your selection; no transactions from this worksheet will be imported.`);continue;}
   if(!bankDraftReady(draft))throw new Error(draft.issue||'Confirm the source account and currency for each worksheet.');
   const parsed=parseBankSpreadsheet([draft.sheet],draft.source,{mapping:draft.mapping,account:draft.account,currency:draft.currency});
   all.push(...parsed.deposits);notes.push(...parsed.warnings);excluded.push(...(parsed.excluded??[]));
  }
  return {deposits:all,warnings:notes,excluded};
 }
 async function retryLookup(){
  if(busy||saving||!monthlyStatements||!lookupFailure)return;
  const code=needsCode?accessCode.current?.value.trim():undefined;
  if(accessCode.current)accessCode.current.value='';
  if(needsCode&&!code){accessCode.current?.focus();accessCode.current?.reportValidity();return;}
  setRetrying(true);
  try{
   const refreshed=await monthlyStatements(month.month,code);
   if(statements?!sameStatements(statements,refreshed):refreshed.length>0){
    // A new match can point at different properties. Keep manual amounts as
    // drafts, but require the user to include those deposits again.
    const edited=Object.keys({...allocations,...priorPeriods,...depositEdits}).map(Number);
    setHeldDrafts(edited);
    setSkipped(previous=>({...previous,...Object.fromEntries(edited.map(index=>[index,true]))}));
    setConfirmedSenders([]);resetReviewSearches();
   }
   if(statements)setError('');
   setStatements(refreshed);setLookupFailure(undefined);
  }catch(e){setLookupFailure(lookupIssue(e,needsCode));}
  finally{setRetrying(false);}
 }
 async function retryPreparation(){
  if(busy||saving)return;setBusy(true);setError('');
  try{
   const next:PreparedBankSheet[]=[];
   for(const draft of sheetDrafts){
    if(!draft.issue||draft.excluded){next.push(draft);continue;}
    try{const prepared=await prepareBankSheet(draft.sheet,draft.source,month,ask);next.push({...prepared,account:prepared.account||draft.account,currency:prepared.currency??draft.currency});}
    catch(e){next.push({...draft,issue:e instanceof Error?e.message:'Interpretation failed.'});}
   }
   updatePreparedSheets(next);
  }finally{setBusy(false);}
 }
 function updatePreparedSheets(drafts:PreparedBankSheet[]){
  setSheetDrafts(drafts);
  setError('');setReviewed(false);setDeposits([]);setWarnings([]);setExcluded([]);resetChoices();
  if(!drafts.every(bankDraftReady))return;
  try{const parsed=parseDrafts(drafts,pdfResult);setDeposits(parsed.deposits);setWarnings(parsed.warnings);setExcluded(parsed.excluded??[]);setReviewed(true);}
  catch(e){setError(e instanceof Error?e.message:'Review the missing bank details.');}
 }
 function reviewExcludedOwner(index:number){
  const resolved=reviewExcluded[index],row=excluded[index];
  if(!resolved?.reviewable||!resolved.date||!resolved.currency||!resolved.account||!resolved.accountIdentity||!validSourceAccount(resolved.account,resolved.accountIdentity)||resolved.amountCents===null||resolved.amountCents<=0)return;
  const ownerIndex=reviewDeposits.filter(d=>d.kind==='owner').length;
  setOwnerQuery('');setOwnerFilter('');
  setDeposits(previous=>[...previous,{kind:'owner',ownerName:'',reference:row.reference??'',source:row.source,sheet:row.sheet,sourceRow:row.sourceRow,date:row.date!,account:row.account!,accountIdentity:row.accountIdentity,currency:row.currency,amountCents:row.amountCents!,description:row.description}]);
  setExcluded(previous=>previous.filter((_,i)=>i!==index));setSkipped(previous=>({...previous,[ownerIndex]:false}));setOwnerPage(Math.floor(ownerIndex/BANK_REVIEW_PAGE_SIZE));
 }
 async function save(){
  if(saving||busy||recheckRequired)return;
  if(ownerReview.profiles.length&&!reviewLinks){
   setReviewLinks(true);
   if(reviewPane.current)reviewPane.current.scrollTop=0;
   return;
  }
  setSaving(true);setError('');
  try{
   if(!protectedBackend)throw new Error('Update the Apps Script deployment to enable receipt-protected bank imports.');
   if(!reviewed||!changes.length)throw new Error('Review the prepared transactions before submitting.');
   if(needsSuffixBackend)throw new Error('Update the Apps Script deployment to save imports using four account digits.');
   if(hasUnresolved)throw new Error('Resolve the missing source details and allocations, or explicitly exclude unresolved items before saving.');
   if(rowCount>500||changes.length>500)throw new Error('Import at most 500 rows and owner updates at a time.');
   if(monthlyStatements&&statements?.length&&matchedStatements){
    const current=await monthlyStatements(month.month).catch(e=>{
     setLookupFailure(lookupIssue(e));
     if(reviewPane.current)reviewPane.current.scrollTop=0;
     throw new Error('Unable to recheck Airtable. Retry before saving the matched payments.');
    });
    if(!sameStatements(statements,current)){
     setStatements(current);resetChoices();
     throw new Error('Airtable statements changed. Review the refreshed matches before saving. No payments were saved.');
    }
   }
   await onApply(changes,snapshot?latest=>prepareFreshBankImport(snapshot,changes,latest,reviewDeposits):undefined);
  }catch(e){
   setReviewLinks(false);
   if(e instanceof BankImportReviewRequired&&snapshot){
    const latest=e.snapshot;
    setAllocations(current=>remapBankAllocationDrafts(snapshot,latest,current));
    // Reuse only the decision to withhold edited deposits, never stale payment IDs.
    // The same source order is retained, even if an account now resolves to a different key.
    const fresh=matchStatement(reviewDeposits,latest.months.find(m=>m.id===month.id)??month,{
     months:latest.months,receipts:latest.bankReceipts,ownerTransfers:latest.ownerTransfers,
    });
    const withheld:Record<string,string>={};
    result.rows.forEach((row,index)=>{
     if(selections[row.selectionKey])withheld[fresh.rows[index].selectionKey]=NO_PAYOUTS;
    });
    setReviewSnapshot(latest);setSelections(withheld);setConfirmedSenders([]);resetReviewSearches();
    if(reviewPane.current)reviewPane.current.scrollTop=0;
    setError('Records changed before saving. Your files are still here. Review the updated matches and allocations before saving again.'+
     (Object.keys(withheld).length?' Edited platform deposits are skipped until you select their payouts again.':''));
   }else setError(e instanceof Error?e.message:'Could not save the import.');
  }finally{setSaving(false);}
 }
 const step=!fileLabel?1:!reviewed||unreadable||missingPdfDetails?2:3;
 const recheckRequired=!!lookupFailure&&!!statements?.length&&matchedStatements>0;
 const canSave=protectedBackend&&reviewed&&rowCount>0&&rowCount<=500&&changes.length<=500&&!hasUnresolved&&!needsSuffixBackend&&!busy&&!saving&&!recheckRequired;
 const countLabel=hasPriorPeriods?(rowCount===1?'Allocation':'Allocations'):(rowCount===1?'Payment Row':'Payment Rows');
 const saveLabel=reviewLinks?'Confirm Links And Save':ownerReview.profiles.length?'Review Owner Links':rowCount?`Save ${rowCount} ${countLabel}`:'Save Payments';
 const saveSummary=retrying?'Checking Airtable…':busy?'Reading bank files…':saving?'Saving payments…'
  :!protectedBackend?'Update the Apps Script deployment before saving bank imports.'
  :error?error
  :needsSuffixBackend?'Update the Apps Script deployment to save imports using four account digits.'
  :unreadable?'Replace the unreadable file or exclude it to continue.'
  :sheetDrafts.some(draft=>draft.issue&&!draft.excluded)?'Retry reading or exclude the highlighted worksheet.'
  :!reviewed&&sheetDrafts.length?'Complete the missing details to see matches.'
  :missingPdfDetails?'Confirm the missing account or currency from your PDF.'
  :Object.keys(ownerReview.errors).length?'Complete or skip the highlighted owner allocations.'
  :rowCount>500||changes.length>500?'More than 500 rows and owner updates. Import fewer files.'
  :reviewed&&!rowCount&&recorded===ownerRows.length&&recorded&&!result.rows.length?'All owner payments are already recorded.'
  :ownerReview.profiles.length?`${rowCount} ${countLabel.toLowerCase()} and ${ownerReview.profiles.length} owner ${ownerReview.profiles.length===1?'profile':'profiles'} to confirm.`
  :reviewed&&!rowCount?'No payment rows ready. Review the matches.'
  :reviewed&&needsDetails?`${needsDetails} to review. Only ready payments will be saved.`:'';
 return <dialog ref={dialog} className="import-modal bank-statement-modal" data-exiting={exiting} inert={exiting}
  aria-labelledby="bank-import-title" aria-describedby="bank-import-description"
  onCancel={e=>{e.preventDefault();if(!busy&&!saving&&!exiting)onClose();}}>
  <header className="import-header">
   <div className="import-header-icon"><Landmark size={23} aria-hidden="true"/></div>
   <div>
    <h2 id="bank-import-title">Import Bank Statement</h2>
    <p id="bank-import-description">Selected Month · {month.label}{hasReportingMonth?(monthlyStatements?' · Other reporting months require review.':' · RBC matches use the file’s reporting month.'):!fileLabel?' · Platform payouts and owner e-Transfers':''}</p>
   </div>
   <FormWindowControls onMinimize={background.minimize} onClose={onClose} closeDisabled={busy||saving}/>
  </header>
  <ImportSteps labels={['Choose Files','Confirm Details','Review Payments']} current={step}/>
  <div className="import-content" ref={reviewPane} aria-busy={busy||saving}>
   {error&&<div className="import-alert" role="alert">{error}</div>}
   {reviewLinks && <section className="owner-links-confirm">
    <h3>Confirm Owner Links</h3>
    <p>Saving records the payments and remembers these links.</p>
    {ownerReview.profiles.map(profile=>{
     const before=snapshot?.owners?.find(owner=>owner.id===profile.id);
     const previous=ownerBankNames(before?.bankName??'').map(ownerKey);
     const names=ownerBankNames(profile.bankName).filter(name=>!previous.includes(ownerKey(name)));
     const assigned=profile.propertyNames.filter(name=>!before?.propertyNames.includes(name));
     return <article key={profile.id}>
      <strong>{before?'Update Owner':'Create Owner'} · {profile.name}</strong>
      {before&&!!names.length&&<p>Add Statement Name · {names.join(', ')}</p>}
      {before&&!!assigned.length&&<p>Assign Property · {assigned.join(', ')}</p>}
      {ownerRows.map((row,index)=>row.owner?.id===profile.id && row.suggestion && ownerReview.notes[index] &&
        <p key={index}>{row.split?.map(p=>p.name).join(' + ')??row.target?.name} · {row.target?.monthLabel}{profile.name!==row.deposit.ownerName&&<> · {row.deposit.ownerName}</>} · Apply {row.deposit.currency} {money(ownerReview.applied[index])}
         {ownerReview.applied[index]!==row.deposit.amountCents&&<> of {money(row.deposit.amountCents)}</>}
        </p>)}
     </article>;
    })}
   </section>}
   <div hidden={reviewLinks} className="bank-review-body">
   <input ref={input} className="import-hidden-input" type="file" accept=".pdf,.xlsx,.xls,.csv,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv" aria-label="Choose Bank Files" multiple onChange={e=>files(e.target.files)}/>
   <div className={`${fileLabel?'import-file-bar':'import-dropzone'}${dragging?' import-dropzone-active':''}`}
    onDragOver={e=>{e.preventDefault();if(!busy&&!saving)setDragging(true);}}
    onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setDragging(false);}}
    onDrop={e=>{e.preventDefault();setDragging(false);return files(e.dataTransfer.files);}}>
    {fileLabel?<><FileText size={19} aria-hidden="true"/><span title={fileLabel}>{fileLabel}</span></>:<>
     <div className="import-upload-icon"><Upload size={28} aria-hidden="true"/></div>
     <h3>Drop Bank Files Here</h3>
     <p>RBC or Wells Fargo PDFs · Excel or CSV exports</p>
    </>}
    <button className={fileLabel?'import-text-button':'import-button import-button-primary'} disabled={busy||saving} onClick={()=>input.current?.click()}>
     {reading?'Reading Bank Files…':fileLabel?'Replace Files':'Choose Bank Files'}
    </button>
    {!fileLabel&&<small>Up to 25 files · 50 MB total · 20 MB per PDF · 10 MB per spreadsheet</small>}
   </div>
   {!fileLabel&&<div className="import-guidance"><ShieldCheck size={19} aria-hidden="true"/><div>
    <p>Files are read locally. If columns are unclear, the app may send a small sample to the configured AI service.</p>
   </div></div>}
   {fileFailures.map((file,index)=><div className={file.excluded?'import-warning':'import-alert'} key={index}>
    <strong>{file.source}</strong><p>{file.message}</p>
    <label className="import-checkbox"><input type="checkbox" disabled={busy||saving} checked={file.excluded} onChange={e=>setFileFailures(previous=>previous.map((row,i)=>i===index?{...row,excluded:e.target.checked}:row))}/> Exclude This Unreadable File</label>
   </div>)}
   {lookupFailure&&<div className="import-warning">
    <p role="status">{lookupFailure==='CODE_REJECTED'?'That code was not accepted. ':''}{needsCode?`Enter your team access code to check ${month.label} statements. Never enter an Airtable token.`
     :lookupFailure==='BAD_REQUEST'?`The n8n workflow rejected the monthly statement request for ${month.label}. Check that the updated workflow is published.`
     :lookupFailure==='AIRTABLE_UNAVAILABLE'?`n8n could not verify all Airtable statements for ${month.label}. Check the read-only connection.`
     :`Airtable could not be reached for ${month.label}. Check your connection.`}
     {' '}{statements?'The previous matches are unverified.':'Only local AR records and bank evidence are available.'} Your files are still here.</p>
    <div className="bank-lookup-retry">
     {needsCode&&<label>Team Access Code
      <input ref={accessCode} type="password" autoComplete="off" required disabled={busy||saving}
       onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void retryLookup();}}}/>
     </label>}
     <button type="button" className="import-button import-button-secondary" disabled={busy||saving} onClick={retryLookup}>
      {retrying?'Checking Airtable…':needsCode?'Connect And Retry':'Retry Airtable'}
     </button>
    </div>
   </div>}
   {heldDrafts.some(index=>skipped[index])&&<p className="import-warning" role="status">Your edited owner allocations are still here. Review and unskip those deposits to include them after the lookup.</p>}
   {statements&&!lookupFailure&&(!statements.length?<p className="import-warning" role="status">No Airtable statements were found for {month.label}. Only the selected AR tab is used for automatic matching.</p>:
    <p className="import-guidance" role="status"><ShieldCheck size={19} aria-hidden="true"/>Airtable · {month.label} · {statements.length} Statements · {matchedStatements} Owner Deposits Matched</p>)}
   {checking&&<div className="import-guidance"><div>
    <p>These US checking exports omit the account and currency. Confirm that they use the same account.</p>
    <button className="import-text-button" disabled={busy||saving} onClick={()=>updatePreparedSheets(checking.drafts)}>Use USD Account Ending {checking.account} For {checking.count} {checking.count===1?'Worksheet':'Worksheets'}</button>
   </div></div>}
   {sheetDrafts.length>0&&<BankSpreadsheetMapping drafts={sheetDrafts} disabled={busy||saving} onRetry={()=>void retryPreparation()} onChange={updatePreparedSheets}/>}
   {pdfSources.some(row=>row.needsCurrency||row.needsAccount)&&<section className="bank-pdf-details import-step-content">
    <h3>Confirm PDF Details</h3>
    {pdfSources.filter(row=>row.needsCurrency||row.needsAccount).map(row=><fieldset className="bank-mapping-sheet" disabled={busy||saving} key={row.source}>
     <legend>{row.source}</legend>
     <BankSourceFields {...row} {...sourceDetails[row.source]} invalidAccount={row.needsAccount&&invalidPdfAccount(row.source)}
      onChange={patch=>{setConfirmedSenders([]);setSourceDetails(previous=>({...previous,[row.source]:{...previous[row.source],...patch}}));}}/>
    </fieldset>)}
   </section>}
   {warnings.length>0&&<details className="import-warning"><summary>Import Notes ({warnings.length})</summary><ul>{warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul></details>}
   {reviewed&&<div className="import-step-content">
    <BankSourceSummary deposits={reviewDeposits} excluded={reviewExcluded} hasPriorPeriods={hasPriorPeriods} ready={rowCount} recorded={recorded} needsDetails={needsDetails}
     hasDuplicates={ownerRows.some(row=>row.duplicate)||result.rows.some(row=>/duplicate|repeated|already|fully allocated/i.test(row.status))}/>
    <BankExcludedCredits rows={reviewExcluded} onReviewOwner={reviewExcludedOwner} disabled={busy||saving}/>
    <BankPlatformMatches key={reviewKey} rows={result.rows} receipts={snapshot?.bankReceipts} selections={selections} disabled={busy||saving}
     onSelect={(key,value)=>setSelections(previous=>({...previous,[key]:value}))}/>
   </div>}
   {reviewed&&ownerRows.length>0&&<section aria-labelledby="bank-owner-title">
    <div className="import-section-heading"><h3 id="bank-owner-title">Owner Payments</h3><span>{ownerRows.length} {ownerRows.length===1?'Deposit':'Deposits'} · {ownerReview.changes.length} Ready</span></div>
    <BankResultFilter label="Owner Results" states={ownerStates} value={ownerFilter} onChange={value=>{setOwnerFilter(value);setOwnerPage(0);}} disabled={busy||saving}/>
    <DepositSearch label="Search Owner Deposits" value={ownerQuery} onChange={value=>{setOwnerQuery(value);setOwnerPage(0);}}
     found={filteredOwners.length} total={ownerRows.length} disabled={busy||saving}/>
    {snapshot?.ownerAllocationSchema!==1&&<p className="import-warning">Update the Apps Script deployment to allocate a deposit across reporting months.</p>}
    {filteredOwners.slice(currentOwnerPage*BANK_REVIEW_PAGE_SIZE,(currentOwnerPage+1)*BANK_REVIEW_PAGE_SIZE).map(({row,index})=>{
     return <OwnerPaymentReview key={`${reviewKey}:${index}`} row={row} referenceEditable={!originalOwnerDeposits[index]?.reference}
      nameEditable={!originalOwnerDeposits[index]?.statementTarget||!originalOwnerDeposits[index]?.ownerName}
      onUndoSender={confirmedSenders.includes(index)?()=>setConfirmedSenders(previous=>previous.filter(i=>i!==index)):undefined}
      onConfirmSender={()=>{
       setConfirmedSenders(previous=>[...previous,index]);
       setSkipped(previous=>{const next={...previous};delete next[index];return next;});
       setAllocations(previous=>{const next={...previous};delete next[index];return next;});
       setPriorPeriods(previous=>({...previous,[index]:[]}));
      }}
      balancePreview={ownerReview.balancePreview} openBalances={ownerReview.openBalances} transactionNote={ownerReview.notes[index]} values={allocations[index]??allocationDraft(row)}
      firstMonth={firstMonth} priorPeriods={priorPeriods[index]}
      onPriorPeriodsChange={snapshot?.ownerPriorPeriodSchema===1&&!row.suggestion?values=>setPriorPeriods(previous=>({...previous,[index]:values})):undefined}
      skipped={ownerDepositSkipped(row,skipped[index])} statementNames={statementNames} onEditDeposit={edit=>{
       setConfirmedSenders(previous=>previous.filter(i=>i!==index));
       setDepositEdits(previous=>({...previous,[index]:edit}));
       setAllocations(previous=>{
        const next={...previous};
        if(row.deposit.statementTarget)delete next[index];
        else next[index]={};
        return next;
       });
       setPriorPeriods(previous=>({...previous,[index]:[]}));
       setSkipped(previous=>({...previous,[index]:false}));
      }}
      disabled={busy||saving} error={ownerReview.errors[index]} onChange={values=>setAllocations(previous=>({...previous,[index]:values}))}
      onSkip={skip=>setSkipped(previous=>({...previous,[index]:skip}))}/>;
    })}
    <BankReviewPager page={currentOwnerPage} total={filteredOwners.length} onPage={setOwnerPage} label="Owner Payment Pages"/>
   </section>}
   {(rowCount>500||changes.length>500)&&<div className="import-warning">More than 500 rows and owner updates. Import fewer files at a time.</div>}
   </div>
  </div>
  <footer className="import-footer">
   <button className="import-button import-button-secondary" disabled={busy||saving} onClick={()=>reviewLinks?setReviewLinks(false):onClose()}>{reviewLinks?'Back To Payments':'Cancel'}</button>
   <span className="bank-save-summary" role="status" id="bank-save-summary" hidden={!saveSummary}>{saveSummary}</span>
   {step!==1&&<button className="import-button import-button-primary" disabled={!canSave} aria-describedby={saveSummary?'bank-save-summary':undefined} onClick={()=>void save()}>{saving?'Saving…':saveLabel}</button>}
  </footer>
 </dialog>;
}
