import {useEffect,useMemo,useRef,useState} from 'react';
import {FileText,Landmark,ShieldCheck,Upload} from 'lucide-react';
import ImportSteps from './ImportSteps';
import {useExiting} from './Presence';
import type {Change,Month,Snapshot,OwnerTransfer} from './types';
import {matchStatement,parseStatement,type BankDeposit,type BankImportExclusion,type BankImportResult} from './bank-statement';
import {netBalance} from './domain';
import {matchOwnerDeposits,applyOwnerChange,ownerDepositSkipped,ownerBankNames,firstReportingMonth,parsePriorPeriods,type PriorPeriodDraft} from './owners';
import OwnerPaymentReview,{allocationDraft,parseAllocations} from './OwnerPaymentReview';
import {BankImportReviewRequired,prepareFreshBankImport,remapBankAllocationDrafts} from './import-save.ts';
import {runProgress,type ReportProgress} from './operation-progress';
import {useBackgroundForm} from './BackgroundWork';
import FormWindowControls from './FormWindowControls';
import BankSpreadsheetMapping,{BankSourceFields,bankDraftReady,type SourceDetails} from './BankSpreadsheetMapping';
import {prepareBankSheet,type PreparedBankSheet,type BankMappingAssistant} from './bank-ai';
import {detectBankColumns,parseBankSpreadsheet,bankMappingCurrency} from './bank-spreadsheet';
import {BankSourceSummary,BankExcludedCredits,BankPlatformMatches,BankReviewPager,BANK_REVIEW_PAGE_SIZE} from './BankImportReview';
import {validSourceAccount,sameBankReference} from './bank-account';
import './import.css';
import './bank-statement.css';

type FileFailure={source:string;message:string;excluded:boolean};
const emptyResult=():BankImportResult=>({deposits:[],warnings:[],excluded:[]});
export default function BankStatementImport({month:initialMonth,onClose,onApply,supported,initialFile,initialOwnerTransfer,snapshot:initialSnapshot,ask}:{ask?:BankMappingAssistant;snapshot?:Snapshot;initialFile?:File;initialOwnerTransfer?:OwnerTransfer;month:Month;onClose:()=>void;onApply:(changes:Change[],prepare?:(latest:Snapshot)=>Change[])=>Promise<void>;supported:boolean}){
 const exiting=useExiting();
 const [dragging,setDragging]=useState(false),[fileLabel,setFileLabel]=useState('');
 const [snapshot,setReviewSnapshot]=useState(initialSnapshot);
 const month=snapshot?.months.find(m=>m.id===initialMonth.id)??initialMonth;
 const dialog=useRef<HTMLDialogElement>(null),input=useRef<HTMLInputElement>(null);
 const [deposits,setDeposits]=useState<BankDeposit[]>([]),[warnings,setWarnings]=useState<string[]>([]),[excluded,setExcluded]=useState<BankImportExclusion[]>([]);
 const [sheetDrafts,setSheetDrafts]=useState<PreparedBankSheet[]>([]),[pdfResult,setPdfResult]=useState<BankImportResult>(emptyResult);
 const [sourceDetails,setSourceDetails]=useState<Record<string,SourceDetails>>({}),[fileFailures,setFileFailures]=useState<FileFailure[]>([]);
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[saving,setSaving]=useState(false),[reviewed,setReviewed]=useState(false);
 const [selections,setSelections]=useState<Record<string,string>>({}),[ownerPage,setOwnerPage]=useState(0);
 const background=useBackgroundForm('Import Bank Statement',busy||saving,saving);
 const protectedBackend=supported&&snapshot?.bankReceiptSchema===1&&Array.isArray(snapshot.bankReceipts);
 useEffect(()=>{const el=dialog.current;if(background.minimized)el?.close();else if(el&&!el.open)el.showModal();},[background.minimized]);
 const [allocations,setAllocations]=useState<Record<number,Record<string,string>>>({}),[skipped,setSkipped]=useState<Record<number,boolean>>({});
 const [priorPeriods,setPriorPeriods]=useState<Record<number,PriorPeriodDraft[]>>({});
 const firstMonth=useMemo(()=>firstReportingMonth(snapshot?.months??[]),[snapshot]);
 const [depositEdits,setDepositEdits]=useState<Record<number,{ownerName:string;reference:string}>>({});
 const pdfSources=useMemo(()=>[...new Set([...pdfResult.deposits,...(pdfResult.excluded??[])].map(row=>row.source))].map(source=>{
  const rows=[...pdfResult.deposits,...(pdfResult.excluded??[])].filter(row=>row.source===source);
  return {source,needsCurrency:rows.some(row=>!row.currency),needsAccount:rows.some(row=>!validSourceAccount(row.account??'',row.accountIdentity))};
 }),[pdfResult]);
 const withSourceDetails=<T extends BankDeposit|BankImportExclusion>(row:T):T=>{
  const detail=sourceDetails[row.source];if(!detail)return row;
  const accountIdentity=detail.account?.replace(/\D/g,'');
  return {...row,...(!row.currency&&detail.currency?{currency:detail.currency}:{}),...((!validSourceAccount(row.account??'',row.accountIdentity))&&accountIdentity&&/^\d{4,34}$/.test(accountIdentity)&&(!row.account||accountIdentity.endsWith(row.account))?{accountIdentity,account:accountIdentity.slice(-4)}:{})};
 };
 const reviewDeposits=useMemo(()=>{let index=0;return deposits.map(item=>{const deposit=withSourceDetails(item);if(deposit.kind!=='owner')return deposit;const edit=depositEdits[index++];return {...deposit,...edit,reference:deposit.reference||edit?.reference||''};});},[deposits,depositEdits,sourceDetails]);
 const reviewExcluded=useMemo(()=>excluded.map(withSourceDetails),[excluded,sourceDetails]);
 const originalOwnerDeposits=useMemo(()=>deposits.filter(deposit=>deposit.kind==='owner'),[deposits]);
 const ownerRows=useMemo(()=>matchOwnerDeposits(reviewDeposits,month,snapshot?.owners??[],snapshot?.ownerTransfers??[],snapshot?.ownerAllocationSchema===1?snapshot.months:[month],snapshot?.bankReceipts??[]),[reviewDeposits,month,snapshot]);
 const result=useMemo(()=>matchStatement(reviewDeposits,month,{receipts:snapshot?.bankReceipts??[],months:snapshot?.months??[month],ownerTransfers:snapshot?.ownerTransfers??[],selections}),[reviewDeposits,month,snapshot,selections]);
 const ownerReview=useMemo(()=>{
  const changes:Change[]=[],errors:Record<number,string>={},notes:Record<number,string>={};
  // Only these arrays are mutated by an allocation preview; avoid copying unrelated workspace data.
  const working=snapshot?{...snapshot,months:snapshot.months.map(m=>({...m,properties:m.properties.map(p=>({...p,payments:[...p.payments]}))})),ownerTransfers:[...(snapshot.ownerTransfers??[])]}:null;
  ownerRows.forEach((row,index)=>{
   if(ownerDepositSkipped(row,skipped[index]))return;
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
    const change:Change={kind:'importOwnerTransfer',ownerId:row.owner.id,monthId:month.id,account:row.deposit.account,accountIdentity:row.deposit.accountIdentity,currency:row.deposit.currency,date:row.deposit.date,reference:row.deposit.reference,source:row.deposit.source,description:row.deposit.sourceDescription??row.deposit.description,sheet:row.deposit.sheet,sourceRow:row.deposit.sourceRow,bankName:row.deposit.ownerName??'',amountCents:row.deposit.amountCents,allocations:split,...(row.existingTransferId?{transferId:row.existingTransferId,priorAllocatedCents:row.previouslyAllocatedCents}:{})};
    applyOwnerChange(working,change);changes.push(change);
    notes[index]=working.ownerTransfers?.find(t=>sameBankReference(t,row.deposit))?.note??'';
   }catch(error){errors[index]=error instanceof Error?error.message:'Review this payment.';}
  });
  return {changes,errors,notes,balancePreview:working&&Object.keys(errors).length===0?Object.fromEntries(working.months.flatMap(m=>m.properties.map(p=>[p.id,netBalance(p)]))):null};
 },[ownerRows,allocations,priorPeriods,skipped,snapshot,month.id]);
 const changes=[...result.changes,...ownerReview.changes];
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
 const needsDetails=ownerRows.filter((row,index)=>!row.duplicate&&!ownerReview.notes[index]&&skipped[index]!==true).length+result.rows.filter(row=>row.status!=='Ready'&&!/already|duplicate/i.test(row.status)).length;
 const currentOwnerPage=Math.min(ownerPage,Math.max(0,Math.ceil(ownerRows.length/BANK_REVIEW_PAGE_SIZE)-1));
 const statementNames=useMemo(()=>(snapshot?.owners??[]).flatMap(owner=>ownerBankNames(owner.bankName)),[snapshot?.owners]);
 useEffect(()=>{const el=dialog.current;el?.showModal();return()=>el?.close();},[]);
 function resetChoices(){setAllocations({});setPriorPeriods({});setSkipped({});setDepositEdits({});setSelections({});setOwnerPage(0);}
 async function files(files:FileList|File[]|null){
  if(!files?.length||busy||saving)return;
  await runProgress(`Reading ${files.length} Bank File${files.length===1?'':'s'}`,report=>readFiles(files,report)).catch(()=>{});
 }
 async function readFiles(files:FileList|File[],report:ReportProgress){
  setBusy(true);setError('');setFileLabel('');setReviewed(false);setDeposits([]);setWarnings([]);setExcluded([]);resetChoices();
  setSheetDrafts([]);setPdfResult(emptyResult());setSourceDetails({});setFileFailures([]);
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
  setDeposits(previous=>[...previous,{kind:'owner',ownerName:'',reference:row.reference??'',source:row.source,sheet:row.sheet,sourceRow:row.sourceRow,date:row.date!,account:row.account!,accountIdentity:row.accountIdentity,currency:row.currency,amountCents:row.amountCents!,description:row.description}]);
  setExcluded(previous=>previous.filter((_,i)=>i!==index));setSkipped(previous=>({...previous,[ownerIndex]:false}));setOwnerPage(Math.floor(ownerIndex/BANK_REVIEW_PAGE_SIZE));
 }
 async function save(){
  if(saving||busy)return;setSaving(true);setError('');
  try{
   if(!protectedBackend)throw new Error('Update the Apps Script deployment to enable receipt-protected bank imports.');
   if(!reviewed||!changes.length)throw new Error('Review the prepared transactions before submitting.');
   if(needsSuffixBackend)throw new Error('Update the Apps Script deployment to save imports using four account digits.');
   if(hasUnresolved)throw new Error('Resolve the missing source details and allocations, or explicitly exclude unresolved items before saving.');
   if(rowCount>500)throw new Error('Import at most 500 payment rows at a time.');
   await onApply(changes,snapshot?latest=>prepareFreshBankImport(snapshot,changes,latest):undefined);
  }catch(e){if(e instanceof BankImportReviewRequired&&snapshot){setAllocations(current=>remapBankAllocationDrafts(snapshot,e.snapshot,current));setReviewSnapshot(e.snapshot);setSelections({});}setError(e instanceof Error?e.message:'Could not save the import.');}finally{setSaving(false);}
 }
 const step=!fileLabel?1:!reviewed||unreadable||missingPdfDetails?2:3;
 const canSave=protectedBackend&&reviewed&&changes.length>0&&rowCount<=500&&!hasUnresolved&&!needsSuffixBackend&&!busy&&!saving;
 const countLabel=hasPriorPeriods?(rowCount===1?'Allocation':'Allocations'):(rowCount===1?'Payment Row':'Payment Rows');
 const saveLabel=rowCount?`Save ${rowCount} ${countLabel}`:'Save Payments';
 const saveSummary=busy?'Reading bank files…':saving?'Waiting for database confirmation…'
  :!protectedBackend?'Update the Apps Script deployment before saving bank imports.'
  :error?error
  :needsSuffixBackend?'Update the Apps Script deployment to save imports using four account digits.'
  :unreadable?'Replace the unreadable file or exclude it to continue.'
  :sheetDrafts.some(draft=>draft.issue&&!draft.excluded)?'Retry reading or exclude the highlighted worksheet.'
  :!reviewed&&sheetDrafts.length?'Fill in the missing details to see matches automatically.'
  :missingPdfDetails?'Confirm the missing account or currency from your PDF.'
  :Object.keys(ownerReview.errors).length?'Complete or skip the highlighted owner allocations.'
  :rowCount>500?'More than 500 payment rows match. Import fewer files.'
  :reviewed&&!rowCount?'No payment rows are ready to save. Review the matches and exclusions.'
  :reviewed?`${rowCount} ${countLabel.toLowerCase()} ready to save.`:'You can review every match before saving.';
 return <dialog ref={dialog} className="import-modal bank-statement-modal" data-exiting={exiting} inert={exiting}
  aria-labelledby="bank-import-title" aria-describedby="bank-import-description"
  onCancel={e=>{e.preventDefault();if(!busy&&!saving&&!exiting)onClose();}}>
  <header className="import-header">
   <div className="import-header-icon"><Landmark size={23} aria-hidden="true"/></div>
   <div>
    <h2 id="bank-import-title">Import Bank Statement</h2>
    <p id="bank-import-description">Match bank deposits to platform payouts and owner e-Transfers for {month.label}.</p>
   </div>
   <FormWindowControls onMinimize={background.minimize} onClose={onClose} closeDisabled={busy||saving}/>
  </header>
  <ImportSteps labels={['Choose Files','Confirm Details','Review Payments']} current={step}/>
  <div className="import-content" aria-busy={busy||saving}>
   {error&&<div className="import-alert" role="alert">{error}</div>}
   {!protectedBackend&&<div className="import-warning">You can review files here. To save them, update the Apps Script deployment with the supplied Code.gs to prevent duplicate allocations.</div>}
   <input ref={input} className="import-hidden-input" type="file" accept=".pdf,.xlsx,.xls,.csv,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv" aria-label="Choose Bank Files" multiple onChange={e=>files(e.target.files)}/>
   <div className={`${fileLabel?'import-file-bar':'import-dropzone'}${dragging?' import-dropzone-active':''}`}
    onDragOver={e=>{e.preventDefault();if(!busy&&!saving)setDragging(true);}}
    onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setDragging(false);}}
    onDrop={e=>{e.preventDefault();setDragging(false);return files(e.dataTransfer.files);}}>
    {fileLabel?<><FileText size={19} aria-hidden="true"/><span title={fileLabel}>{fileLabel}</span></>:<>
     <div className="import-upload-icon"><Upload size={28} aria-hidden="true"/></div>
     <h3>Drop Bank Files Here</h3>
     <p>Use RBC or Wells Fargo PDF statements, or Excel and CSV bank exports.</p>
    </>}
    <button className={fileLabel?'import-text-button':'import-button import-button-primary'} disabled={busy||saving} onClick={()=>input.current?.click()}>
     {busy?'Reading Bank Files…':fileLabel?'Replace Files':'Choose Bank Files'}
    </button>
    {!fileLabel&&<small>Up to 25 files · 50 MB total · 20 MB per PDF · 10 MB per spreadsheet</small>}
   </div>
   {!fileLabel&&<div className="import-guidance"><ShieldCheck size={19} aria-hidden="true"/><div>
    <strong>How Files Are Processed</strong>
    <p>Your browser reads the files. If it cannot identify the columns, a limited worksheet sample may go to the configured AI service. Original amounts stay unchanged.</p>
   </div></div>}
   {fileFailures.map((file,index)=><div className={file.excluded?'import-warning':'import-alert'} key={index}>
    <strong>{file.source}</strong><p>{file.message}</p>
    <label className="import-checkbox"><input type="checkbox" disabled={busy||saving} checked={file.excluded} onChange={e=>setFileFailures(previous=>previous.map((row,i)=>i===index?{...row,excluded:e.target.checked}:row))}/> Exclude This Unreadable File</label>
   </div>)}
   {sheetDrafts.length>0&&<BankSpreadsheetMapping drafts={sheetDrafts} disabled={busy||saving} onRetry={()=>void retryPreparation()} onChange={updatePreparedSheets}/>}
   {pdfSources.some(row=>row.needsCurrency||row.needsAccount)&&<section className="bank-pdf-details import-step-content">
    <h3>Confirm PDF Details</h3>
    {pdfSources.filter(row=>row.needsCurrency||row.needsAccount).map(row=><fieldset className="bank-mapping-sheet" disabled={busy||saving} key={row.source}>
     <legend>{row.source}</legend>
     <BankSourceFields {...row} {...sourceDetails[row.source]} invalidAccount={row.needsAccount&&invalidPdfAccount(row.source)}
      onChange={patch=>setSourceDetails(previous=>({...previous,[row.source]:{...previous[row.source],...patch}}))}/>
    </fieldset>)}
   </section>}
   {warnings.length>0&&<details className="import-warning"><summary>Import Notes ({warnings.length})</summary><ul>{warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul></details>}
   {reviewed&&<div className="import-step-content"><BankSourceSummary deposits={reviewDeposits} excluded={reviewExcluded} hasPriorPeriods={hasPriorPeriods} ready={rowCount} needsDetails={needsDetails}/><BankExcludedCredits rows={reviewExcluded} onReviewOwner={reviewExcludedOwner} disabled={busy||saving}/>{!deposits.length&&<p>No supported deposits are ready to match. Review excluded credits and source details above.</p>}<BankPlatformMatches rows={result.rows} selections={selections} disabled={busy||saving} onSelect={(key,value)=>setSelections(previous=>({...previous,[key]:value}))}/></div>}
   {reviewed&&ownerRows.length>0&&<section aria-labelledby="bank-owner-title">
    <div className="import-section-heading"><h3 id="bank-owner-title">Owner Payments</h3><span>{ownerRows.length} {ownerRows.length===1?'Deposit':'Deposits'} · {ownerReview.changes.length} Ready</span></div>
    <p className="owner-help">Only exact, unique matches are preselected. Choose Edit to confirm a sender and bank reference, then split the payment across properties or months. {snapshot?.ownerPriorPeriodSchema===1&&'Use Add Prior Period Payment for charges before the first reporting month. '}Any remainder stays on the receipt.</p>
    {snapshot?.ownerAllocationSchema!==1&&<p className="import-warning">Update the Apps Script deployment to allocate a deposit across reporting months.</p>}
    {ownerRows.slice(currentOwnerPage*BANK_REVIEW_PAGE_SIZE,(currentOwnerPage+1)*BANK_REVIEW_PAGE_SIZE).map((row,offset)=>{
     const index=currentOwnerPage*BANK_REVIEW_PAGE_SIZE+offset;
     return <OwnerPaymentReview key={index} row={row} referenceEditable={!originalOwnerDeposits[index]?.reference}
      balancePreview={ownerReview.balancePreview} transactionNote={ownerReview.notes[index]} values={allocations[index]??allocationDraft(row)}
      firstMonth={firstMonth} priorPeriods={priorPeriods[index]}
      onPriorPeriodsChange={snapshot?.ownerPriorPeriodSchema===1?values=>setPriorPeriods(previous=>({...previous,[index]:values})):undefined}
      skipped={ownerDepositSkipped(row,skipped[index])} statementNames={statementNames} onEditDeposit={edit=>{
       setDepositEdits(previous=>({...previous,[index]:edit}));
       setAllocations(previous=>({...previous,[index]:{}}));
       setPriorPeriods(previous=>({...previous,[index]:[]}));
       setSkipped(previous=>({...previous,[index]:false}));
      }}
      disabled={busy||saving} error={ownerReview.errors[index]} onChange={values=>setAllocations(previous=>({...previous,[index]:values}))}
      onSkip={skip=>setSkipped(previous=>({...previous,[index]:skip}))}/>;
    })}
    <BankReviewPager page={currentOwnerPage} total={ownerRows.length} onPage={setOwnerPage} label="Owner Payment Pages"/>
   </section>}
   {rowCount>500&&<div className="import-warning">More than 500 payment rows match. Import fewer files at a time.</div>}
  </div>
  <footer className="import-footer">
   <button className="import-button import-button-secondary" disabled={busy||saving} onClick={onClose}>Cancel</button>
   <span className="bank-save-summary" role="status" id="bank-save-summary">{saveSummary}</span>
   {step!==1&&<button className="import-button import-button-primary" disabled={!canSave} aria-describedby="bank-save-summary" onClick={()=>void save()}>{saving?'Saving…':saveLabel}</button>}
  </footer>
 </dialog>;
}
