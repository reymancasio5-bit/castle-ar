import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, Building2, CalendarDays, Check, CheckCircle2, ChevronDown, Download, FileSpreadsheet, FolderOpen, Info, Layers, ShieldCheck, SlidersHorizontal, Upload, UserRound, X } from 'lucide-react';
import ImportSteps from './ImportSteps';
import type { ImportProps } from './types.ts';
import { money, parseMoney } from './domain.ts';
import { airbnbColumns, destinations, inferColumns, isTotal, normalizePropertyName, type ImportDestination, type ImportSheet } from './import.ts';
import type { PropertyImportOptions } from './property-import.ts';
import { readSpreadsheet } from './excel.ts';
import { buildBulkImportPreview } from './bulk-import.ts';
import { amountFields, downloadAmountTemplate, matchAmounts, prepareMatchedAmounts, suggestAmountColumns, wrongTemplateMonth, type AmountField, type RowChoices } from './amount-matching.ts';
import AmountMatches from './AmountMatches';
import {ImportReviewRequired,prepareFreshBulkImport} from './import-save.ts';
import { useExiting } from './Presence';
import './import.css';
import ManagerSelect from './ManagerSelect';
import {useConfirmation} from './Confirmation';
import {runProgress,type ReportProgress} from './operation-progress';
import {useBackgroundForm} from './BackgroundWork';
import FormWindowControls from './FormWindowControls';

const PAGE_SIZE = 30;
const initialOptions: PropertyImportOptions = { headerRow: 0, nameColumn: 0, amountColumn: 1, destination: 'Airbnb1', sumDuplicates: false, propertyName: '', manager: '', total: '', airbnbSlot: 'auto', airbnbRecipient: '' };
type ImportFile = { name: string; sheets: ImportSheet[]; sheetIndex: number; options: PropertyImportOptions };
function columnLetter(index: number) {
  let result = '';
  for (let current = index + 1; current > 0; current = Math.floor((current - 1) / 26)) result = String.fromCharCode(65 + (current - 1) % 26) + result;
  return result;
}
function cellText(value: unknown) { return value == null ? '' : value instanceof Date ? value.toISOString().slice(0, 10) : String(value); }
function fileOptions(sheet:ImportSheet, headerRow = inferColumns(sheet).headerRow) {
  const suggestion = suggestAmountColumns(sheet,headerRow);
  return {...initialOptions,headerRow,nameColumn:suggestion.nameColumn,amountColumn:suggestion.amountColumn};
}
const paymentLabels:Record<ImportDestination,string> = {
  total:'Expected Amount',Owner:'Owner Payment',Vrbo:'Vrbo Payment',
  Airbnb1:'Airbnb Payment 1',Airbnb2:'Airbnb Payment 2',Airbnb3:'Airbnb Payment 3',
};

export function ImportWizard({ airbnbRecipientSupported=false, initialFile, initialListing, month: initialMonth, propertyCatalog = initialMonth.properties, managers = [], onManageManagers, onClose, onApply }: ImportProps) {
  const [month,setReviewMonth]=useState(initialMonth);
  const askConfirmation=useConfirmation();
  const exiting = useExiting();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState(1);
  const [files, setFiles] = useState<ImportFile[]>([]);
  const [fileIndex, setFileIndex] = useState(0);
  const [matchByName, setMatchByName] = useState(false);
  const [matchField, setMatchField] = useState<AmountField | ''>('');
  const [paymentChosen, setPaymentChosen] = useState(false);
  const [choices, setChoices] = useState<RowChoices>({});
  function startingDestination() {
    const record = month.properties.find(p=>!p.bundleOnly && initialListing && normalizePropertyName(p.name)===normalizePropertyName(initialListing.name));
    return {propertyName:initialListing?.name??'',manager:record?.manager??initialListing?.manager??'',
      total:record ? (record.totalCents/100).toFixed(2) : initialListing?.total??''};
  }
  const [destination, setDestination] = useState(startingDestination);
  const [airbnbRecipient, setAirbnbRecipient] = useState<PropertyImportOptions['airbnbRecipient']>('');
  const activeFile = files[fileIndex];
  const sheets = activeFile?.sheets ?? [];
  const sheetIndex = activeFile?.sheetIndex ?? 0;
  const monthlyRecord = month.properties.find(p=>!p.bundleOnly && normalizePropertyName(destination.propertyName)===normalizePropertyName(p.name));
  const targetAr=!!monthlyRecord && ((monthlyRecord.totalCents===0 && destination.total.trim()!=='') || (!!initialListing && normalizePropertyName(destination.propertyName)===normalizePropertyName(initialListing.name)));
  const options = { ...(activeFile?.options ?? initialOptions), ...destination, targetAr };
  function setOptions(update: (current: PropertyImportOptions) => PropertyImportOptions) {
    setFiles(current => current.map((file, index) => index === fileIndex ? { ...file, options: update(file.options) } : file));
  }
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const background=useBackgroundForm('Import Spreadsheets',loading||saving,saving);
  useEffect(()=>{
    const dialog=dialogRef.current;
    if(background.minimized)dialog?.close();else if(dialog&&!dialog.open)dialog.showModal();
  },[background.minimized]);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [page, setPage] = useState(0);
  const [rowFilter, setRowFilter] = useState('all');
  const requestRef = useRef(0);
  const sheet = sheets[sheetIndex];
  const mappings = useMemo(() => files.map(file => airbnbColumns(file.sheets[file.sheetIndex], file.options.headerRow)), [files]);
  const mapping = mappings[fileIndex];
  const airbnb = !!mapping?.recognized;
  const hasAirbnbFiles = mappings.some(item => item.recognized);
  const manual = files.length === 1 && !airbnb;
  const matching = manual && matchByName;
  const amountColumn = airbnb ? mapping.amount : options.amountColumn;
  const nameColumn = airbnb ? mapping.listing : options.nameColumn;
  let bundleOnly=false;try{bundleOnly=!targetAr&&airbnb&&(parseMoney(options.total)??0)===0;}catch{/* Preview displays validation errors. */}
  const selectedProperty = month.properties.find(property => !!property.bundleOnly===bundleOnly && normalizePropertyName(property.name) === normalizePropertyName(options.propertyName));
  const propertySuggestions = [...new Map([...month.properties, ...propertyCatalog].map(property => [normalizePropertyName(property.name), property])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const listingNames = useMemo(() => {
    const names = new Map<string,string>();
    files.forEach((file,index)=>{
      const column = mappings[index].recognized ? mappings[index].listing : file.options.nameColumn;
      if (column < 0) return;
      for (const row of file.sheets[file.sheetIndex].rows.slice((file.options.headerRow ?? -1)+1)) {
        const name = cellText(row[column]?.value).trim();
        if (name && !isTotal(name)) names.set(normalizePropertyName(name),name);
      }
    });
    return [...names.values()];
  },[files,mappings]);
  const suggestedProperty = listingNames.length === 1 && propertySuggestions.find(p=>normalizePropertyName(p.name)===normalizePropertyName(listingNames[0]));
  function chooseProperty(name: string) {
    const existing = month.properties.find(property => !property.bundleOnly && normalizePropertyName(property.name) === normalizePropertyName(name));
    const catalog = propertySuggestions.find(property => normalizePropertyName(property.name) === normalizePropertyName(name));
    setDestination(current => {
      const leavingExisting = month.properties.some(property => normalizePropertyName(property.name) === normalizePropertyName(current.propertyName));
      return { ...current, propertyName: name, manager: existing?.manager ?? catalog?.manager ?? (leavingExisting ? '' : current.manager), total: existing ? (existing.totalCents / 100).toFixed(2) : leavingExisting ? '' : current.total };
    });
  }
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => {
      requestRef.current++;
      dialog?.close();
      previouslyFocused?.focus();
    };
  }, []);

  const matchInput = useMemo(() => matching && matchField ? {
    sheet,fileName:activeFile.name,choices,options:{...activeFile.options,destination:matchField},
  } : null, [matching,matchField,activeFile,choices,sheet]);
  const previewState = useMemo(() => {
    if (!files.length) return { preview: null, error: '' };
    if (manual) {
      if (sheet.error) return {preview:null,error:sheet.error};
      if (wrongTemplateMonth(sheet,month)) return {preview:null,error:'Select the month shown on the template.'};
      if (matching && nameColumn < 0) return {preview:null,error:'Choose the property column.'};
      if (amountColumn < 0) return {preview:null,error:'Choose the amount column.'};
      if (matching && !matchInput) return {preview:null,error:'Choose which field to update.'};
      if (!matching && !paymentChosen) return {preview:null,error:'Choose which payment to update.'};
    }
    try {
      if (matchInput) return {preview:matchAmounts(month,matchInput),error:''};
      return { preview: buildBulkImportPreview(month, files.map(file => ({ fileName: file.name, sheet: file.sheets[file.sheetIndex], options: { ...file.options, ...destination, targetAr } })), { airbnbRecipient: airbnbRecipient === 'castle' && !airbnbRecipientSupported ? undefined : airbnbRecipient }), error: '' };
    }
    catch (cause) { return { preview: null, error: cause instanceof Error ? cause.message : 'Check the selected columns.' }; }
  }, [month, files, destination, airbnbRecipient, airbnbRecipientSupported,matchInput,manual,matching,paymentChosen,targetAr,nameColumn,amountColumn,sheet]);
  const preview = previewState.preview;
  const columnCount = sheet?.rows.reduce((max, row) => Math.max(max, row.length), 0) ?? 0;
  const columns = Array.from({ length: columnCount }, (_, index) => {
    const heading = options.headerRow === null ? '' : cellText(sheet?.rows[options.headerRow]?.[index]?.value);
    const start = (options.headerRow ?? -1) + 1;
    const examples = sheet.rows.slice(start,start+15).map(row=>row[index]?.formatted || cellText(row[index]?.value)).filter(value=>value.trim()).slice(0,2);
    return { index, label: `${columnLetter(index)} — ${heading || 'No Heading'}`, examples: examples.join('  ·  ') };
  });
  const visibleRows = preview?.rows.filter(row => rowFilter === 'all' || row.status === rowFilter) ?? [];
  const pageCount = Math.max(1, Math.ceil(visibleRows.length / PAGE_SIZE));
  const activePage = Math.min(page, pageCount - 1);
  const pageRows = visibleRows.slice(activePage * PAGE_SIZE, (activePage + 1) * PAGE_SIZE);

  async function chooseFiles(selected: FileList | File[] | null) {
    if (!selected?.length || loading || saving) return;
    await runProgress(`Reading ${selected.length} File${selected.length===1?'':'s'}`,report=>readSelectedFiles(selected,report)).catch(()=>{});
  }
  async function readSelectedFiles(selected: FileList | File[], report:ReportProgress) {
    if (!selected?.length) return;
    const uploads = Array.from(selected);
    if (uploads.length > 50 || uploads.reduce((sum, file) => sum + file.size, 0) > 50 * 1024 * 1024) {
      const message='Choose up to 50 files, with a combined size of at most 50 MB.';
      setError(message);throw new Error(message);
    }
    const request = ++requestRef.current;
    setLoading(true);
    setError('');
    try {
      const nextFiles: ImportFile[] = [];
      for (const file of uploads) {
        let nextSheets: ImportSheet[];
        try { nextSheets = await readSpreadsheet(file,progress=>report({...progress,label:`File ${nextFiles.length+1} Of ${uploads.length}: ${file.name} · ${progress.label}`})); }
        catch (cause) { throw new Error(`${file.name}: ${cause instanceof Error ? cause.message : 'The file could not be read.'}`); }
        if (request !== requestRef.current) throw new Error('File reading was cancelled.');
        const nextIndex = Math.max(0, nextSheets.findIndex(candidate => !candidate.error && candidate.rows.length));
        nextFiles.push({ name: file.name, sheets: nextSheets, sheetIndex: nextIndex, options: fileOptions(nextSheets[nextIndex]) });
      }
      if (request !== requestRef.current) throw new Error('File reading was cancelled.');
      setDestination(startingDestination());
      setAirbnbRecipient('');
      setFiles(nextFiles);
      const first = nextFiles[0];
      resetMapping(first.sheets[first.sheetIndex],first.options);
      setFileIndex(0);
      setStep(2);
      setPage(0);
      setRowFilter('all');
    } catch (cause) {
      if (request === requestRef.current) setError(cause instanceof Error ? cause.message : 'The file could not be read.');
      throw cause;
    } finally {
      if (request === requestRef.current) setLoading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  useEffect(()=>{if(initialFile)void chooseFiles([initialFile]);},[initialFile]);

  function resetMapping(source: ImportSheet,next:PropertyImportOptions) {
    setChoices({});
    setMatchField(suggestAmountColumns(source,next.headerRow).field);
    setMatchByName(next.nameColumn >= 0 && (!initialListing || source.name.startsWith('AR Amounts ')) && month.properties.some(p=>!p.bundleOnly));
    setPaymentChosen(false);
  }
  function changeSheet(index: number) {
    const next = fileOptions(sheets[index]);
    setDestination(startingDestination());
    setAirbnbRecipient('');
    resetMapping(sheets[index],next);
    setFiles(current => current.map((file, i) => i === fileIndex ? { ...file, sheetIndex: index, options: next } : file));
    setPage(0);
    setError('');
  }
  function changeHeader(headerRow:number | null) {
    const next = fileOptions(sheet,headerRow);
    setOptions(()=>next);
    resetMapping(sheet,next);
    if (manual) setMatchByName(matchByName);
  }
  function changeColumn(field:'nameColumn'|'amountColumn',index:number) {
    setOptions(current=>({...current,[field]:index}));
    setChoices({});
    if (field==='amountColumn') {
      setPaymentChosen(false);
      setMatchField('');
    }
  }

  async function applyImport() {
    if (!preview?.changes.length || reviewBlocked || saving || exiting) return;
    setSaving(true);
    setError('');
    try {
      // The complete, validated mutation list is sent in one save operation.
      const entries=files.map(file=>({fileName:file.name,sheet:file.sheets[file.sheetIndex],options:{...file.options,...destination,targetAr,airbnbRecipient:airbnbRecipient==='castle'&&!airbnbRecipientSupported?undefined:airbnbRecipient}}));
      await onApply(preview.changes,latest=>matchInput ? prepareMatchedAmounts(month,matchInput,preview.changes,latest) : prepareFreshBulkImport(month,entries,preview.changes,latest));
      onClose();
    } catch (cause) {
      if(cause instanceof ImportReviewRequired){setReviewMonth(cause.month);setPage(0);setStep(2);}
      setError(cause instanceof Error ? cause.message : 'The import could not be saved. Your preview is still available.');
    } finally { setSaving(false); }
  }

  const contentRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    content.scrollTop = 0;
    if (step !== 1 || !initialFile) content.focus({preventScroll:true});
  }, [step, initialFile]);

  const reviewBlocked = loading || !preview || !preview.rows.length || preview.invalidCount > 0 || preview.unmatchedCount > 0;
  const reviewHint = loading ? 'Reading the selected files…'
    : matching || manual && wrongTemplateMonth(sheet,month) ? previewState.error || (preview?.rows.length ? 'Resolve or skip flagged rows.' : 'Check the header row and worksheet.')
    : !options.propertyName.trim() ? 'Choose a property or enter a new name.'
    : !selectedProperty && !options.manager ? 'Select an account manager.'
    : (!airbnb || targetAr) && !options.total.trim() ? 'Enter the expected amount.'
    : hasAirbnbFiles && !airbnbRecipient ? 'Choose who received the Airbnb payout.'
    : previewState.error || (reviewBlocked ? 'Check the worksheet and header row.' : '');
  const destinationLabel = bundleOnly ? 'Bundle Matching' : 'Accounts Receivable';
  const matchLabel = amountFields.find(field=>field.value===matchField)?.label;
  const reviewTotal = preview?.changes.reduce((sum,change)=>{
    if (change.kind==='setTotal') return sum+(matching?change.amountCents:0);
    if (change.kind==='updatePayment') return sum+(change.fields.amountCents??0);
    if (change.kind==='appendPayments') return sum+change.payments.reduce((subtotal,p)=>subtotal+p.amountCents,0);
    if (change.kind==='addProperty') return sum+[...change.initialPayments??[],...change.additionalPayments??[]].reduce((subtotal,p)=>subtotal+p.amountCents,0);
    return sum;
  },0) ?? 0;
  const fileCount = files.length + (files.length === 1 ? ' File' : ' Files');
  function showFileSettings(index:number) {
    setFileIndex(index);
    setPage(0);
    setError('');
    const settings=settingsRef.current;
    if (settings) {
      settings.open=true;
      settings.querySelector('summary')?.focus({preventScroll:true});
      settings.scrollIntoView({block:'start'});
    }
  }

  return createPortal(
    <dialog ref={dialogRef} className="import-modal spreadsheet-modal" data-exiting={exiting} inert={exiting} aria-labelledby="import-title" aria-describedby="import-description"
      onCancel={event => { event.preventDefault(); if (exiting)return;if(loading||saving)background.minimize();else onClose(); }}
      onClick={event => {
        if (event.target !== event.currentTarget || saving || loading || exiting) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
      }}>
      <header className="import-header">
        <div className="import-header-icon"><FileSpreadsheet size={24} aria-hidden="true" /></div>
        <div>
          <h2 id="import-title">Import Spreadsheets</h2>
          <p id="import-description"><CalendarDays size={14} aria-hidden="true"/>{month.label}<span aria-hidden="true">·</span>Excel &amp; CSV</p>
        </div>
        <FormWindowControls onMinimize={background.minimize} onClose={onClose} closeDisabled={saving||loading}/>
      </header>
      <ImportSteps current={step} labels={['Choose Files','Match Amounts','Review & Import']}/>

      <div className="import-content" ref={contentRef} tabIndex={-1} role="region" aria-label={`Step ${step} of 3`} aria-busy={loading || saving}>
        {error && <div className="import-alert" role="alert">{error}</div>}
        <input ref={fileRef} type="file" multiple accept=".xlsx,.xls,.csv" className="import-hidden-input" tabIndex={-1} aria-label="Choose Spreadsheet Files" onChange={event => void chooseFiles(event.target.files)} />
        <div className="import-step-content" key={step}>
        {step === 1 && <>
          <div className={`import-dropzone ${dragging ? 'import-dropzone-active' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); if (!loading) void chooseFiles(event.dataTransfer.files); }}>
            <div className="import-upload-icon" aria-hidden="true"><FileSpreadsheet size={34}/><Upload size={20}/></div>
            <h3>{loading ? 'Reading Spreadsheets…' : 'Drop Your Files Here'}</h3>
            <p>Use a property list with amounts, a payment file or Airbnb exports for one property.</p>
            <button className="import-button import-button-primary" disabled={loading} onClick={() => fileRef.current?.click()}>
              <FolderOpen size={17} aria-hidden="true"/>{loading ? 'Reading Files…' : 'Choose Files'}
            </button>
            <small>XLSX, XLS or CSV · 10 MB per file<br/>Up to 50 files · 50 MB and 10,000 rows total</small>
          </div>
          {month.properties.some(p=>!p.bundleOnly) && <div className="amount-template">
            <div><strong>Update Several Properties</strong>
              <p>Use one amount type per file. Blank keeps the current amount. Zero replaces it.</p>
            </div>
            <button className="import-button import-button-secondary" type="button" disabled={loading} onClick={()=>{
              try { downloadAmountTemplate(month); }
              catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not download the template.'); }
            }}><Download size={16}/>Download Template</button>
          </div>}
          <div className="import-guidance"><ShieldCheck size={19} aria-hidden="true" /><div>Your browser reads files locally. Only confirmed changes are saved.</div></div>
        </>}

        {step === 2 && sheet && <>
          {manual && <div className="amount-mode" role="group" aria-label="How To Match Amounts">
            <button type="button" aria-pressed={matching} onClick={()=>setMatchByName(true)}><Layers size={18}/>Match By Property Name</button>
            <button type="button" aria-pressed={!matching} onClick={()=>setMatchByName(false)}><Building2 size={18}/>One Property</button>
          </div>}
          {!matching && <div className="import-setup">
            <section className="import-property" aria-labelledby="import-property-title">
              <h3 id="import-property-title">Property Details</h3>
              <p>{airbnb ? 'All files go to this property.' : 'All amounts go to this property.'}</p>
              {listingNames.length === 1 && <div className="amount-suggestion">
                <span>In File</span> <strong>{listingNames[0]}</strong>
                {suggestedProperty && !selectedProperty && <button type="button" className="import-text-button" onClick={()=>chooseProperty(suggestedProperty.name)}>Use Match</button>}
              </div>}
              {manual && listingNames.length>1 && <div className="import-warning">Several property names found. <button type="button" className="import-text-button" onClick={()=>setMatchByName(true)}>Match By Property Name</button></div>}
              {files.length>1 && listingNames.length>1 && <div className="import-warning">Check that all listing names belong to this property.</div>}
              <div className="import-field-grid">
                <label className="import-field import-field-full">Property Name
                  <input type="text" list="import-properties" value={options.propertyName} maxLength={160} placeholder="Search or enter a new property" onChange={event => chooseProperty(event.target.value)} />
                  <datalist id="import-properties">{propertySuggestions.map(property => <option key={normalizePropertyName(property.name)} value={property.name} />)}</datalist>
                </label>
                {!selectedProperty && <div className="import-field">
                  <label htmlFor="import-manager">Account Manager</label>
                  <ManagerSelect id="import-manager" managers={managers} required value={options.manager} onChange={manager=>setDestination(current=>({...current,manager}))}/>
                  {!managers.some(m=>m.active)&&<button type="button" className="button quiet compact" onClick={async()=>{if(await askConfirmation({title:'Leave This Import?',message:'Opening Account Managers will discard this import, including loaded files and mapping choices.',confirmLabel:'Discard And Continue',destructive:true}))onManageManagers?.();}}>Add Account Manager</button>}
                </div>}
                <label className={`import-field${selectedProperty?' import-field-full':''}`}>Expected Amount
                  <input type="text" inputMode="decimal" value={options.total} placeholder="0.00" aria-describedby="import-amount-help" onChange={event => setDestination(current => ({ ...current, total: event.target.value }))} />
                </label>
              </div>
              <p id="import-amount-help">{!bundleOnly && monthlyRecord ? `Saved fee for ${month.label} is ${money(monthlyRecord.totalCents)}. Edit to replace it.` : airbnb?'Enter the fee owed to Castle. Blank or 0 means bundle matching only.':'Enter the fee owed to Castle, or 0 if none.'}</p>
              {hasAirbnbFiles&&<fieldset className="import-recipient">
                <legend>Airbnb Payment Received By</legend>
                {(['castle','owner'] as const).map(value=>{
                  const Icon=value==='castle'?Building2:UserRound;
                  return <label key={value}>
                    <Icon size={18} aria-hidden="true"/>{value==='castle'?'Castle':'Owner'}
                    <input type="radio" name="airbnb-recipient" value={value} checked={airbnbRecipient===value} disabled={value==='owner'&&!airbnbRecipientSupported} onChange={()=>setAirbnbRecipient(value)}/>
                  </label>;
                })}
                <p>{!airbnbRecipientSupported?'Owner payouts require a system update.':'Owner payouts don’t reduce the balance.'}</p>
              </fieldset>}
            </section>
            <aside className="import-summary" aria-label="Import Summary">
              <div className="import-files-heading">
                <h3>Selected Files <span>{files.length}</span></h3>
                <button type="button" className="import-text-button" disabled={loading || saving} onClick={() => fileRef.current?.click()}>{loading ? 'Reading…' : 'Change Files'}</button>
              </div>
              <div className="import-file-queue" aria-label="Files To Import">
                {files.map((file, index) => <div key={`${file.name}-${index}`} className="import-file-item">
                  <button className="import-file-select" aria-pressed={fileIndex===index} aria-controls="import-settings" title={`View settings for ${file.name}`} onClick={()=>showFileSettings(index)}>
                    <FileSpreadsheet size={19} aria-hidden="true"/>
                    <span>
                      <strong>{file.name}</strong>
                      <small>{mappings[index].recognized
                        ? `Airbnb · Amount (${columnLetter(mappings[index].amount)})`
                        : 'Manual Mapping'} · {file.sheets[file.sheetIndex].name}</small>
                    </span>
                  </button>
                  <button className="import-icon-button" aria-label={`Remove ${file.name}`} onClick={() => { setFiles(current => current.filter((_, i) => i !== index)); setFileIndex(0); if (files.length === 1) setStep(1); }}><X size={16} /></button>
                </div>)}
              </div>
              <div className="import-destination" aria-label="Import Destination" role="status">
                <span>Destination</span>
                <strong><Layers size={17} aria-hidden="true"/>{destinationLabel}</strong>
                {bundleOnly && <p>Payouts won’t create a balance.</p>}
              </div>
              {options.propertyName.trim()&&<p className="import-record-note">
                <Info size={15} aria-hidden="true"/>
                {selectedProperty
                  ? selectedProperty.manager ? `Managed by ${selectedProperty.manager}.` : 'No Manager Assigned'
                  : `Creates a record for ${month.label}.`}
              </p>}
            </aside>
          </div>}

          <details className="import-settings" ref={settingsRef} id="import-settings" open={!airbnb || !!sheet.error}>
            <summary><SlidersHorizontal size={17} aria-hidden="true"/>{matching?'Match Columns':'File Settings & Preview'}<span>{airbnb?'Airbnb Detected':matching?month.label:'One Property'}</span><ChevronDown size={17} aria-hidden="true"/></summary>
            <div className="import-settings-body">
              <div className="import-section-heading"><h3>{activeFile.name}</h3>{matching ? <button type="button" className="import-text-button" onClick={()=>fileRef.current?.click()} disabled={loading}>Change File</button> : <span>File {fileIndex + 1} of {files.length}</span>}</div>
              <div className="import-field-grid">
                <label className="import-field">Worksheet<select value={sheetIndex} onChange={event => changeSheet(Number(event.target.value))}>{sheets.map((candidate, index) => <option value={index} key={`${candidate.name}-${index}`}>{candidate.name}</option>)}</select></label>
                <div className="import-field"><label htmlFor="import-header-row">Header Row</label><div className="import-header-controls"><input id="import-header-row" type="number" min={1} max={sheet.rows.length || 1} disabled={options.headerRow === null} value={options.headerRow === null ? '' : options.headerRow + 1} onChange={event => changeHeader(Number(event.target.value)-1)} /><label className="import-checkbox"><input type="checkbox" checked={options.headerRow === null} onChange={event => changeHeader(event.target.checked ? null : 0)} />No Headers</label></div></div>
                {airbnb ? <label className="import-field import-field-full">Save Airbnb Payments To<select disabled={files.length > 1} value={files.length > 1 ? 'auto' : options.airbnbSlot} onChange={event => setOptions(current => ({ ...current, airbnbSlot: event.target.value as PropertyImportOptions['airbnbSlot'] }))}><option value="auto">Fill empty slots, then append rows (skip identical imports)</option>{[1, 2, 3].map(slot => <option key={slot} value={String(slot)}>Replace starting at Airbnb payment {slot}</option>)}</select>
                  <small>Payments use Amount ({columnLetter(mapping.amount)}). Bundles use Paid out ({columnLetter(mapping.paidOut)}). Payout dates use {mapping.arrival >= 0
                    ? 'Arriving by date.'
                    : 'Date on the Payout row.'}</small>
                </label> : <>
                  {matching && <label className="import-field">Property Column
                    <select aria-label="Property Column" value={nameColumn} onChange={event=>changeColumn('nameColumn',Number(event.target.value))}>
                      <option value={-1}>Choose Property Names</option>
                      {columns.map(column=><option value={column.index} key={column.index}>{column.label} {column.examples && ` · ${column.examples}`}</option>)}
                    </select>
                    <small className="amount-sample">{columns[nameColumn]?.examples}</small>
                  </label>}
                  <label className="import-field">Amount Column
                    <select aria-label="Amount Column" value={amountColumn} onChange={event=>changeColumn('amountColumn',Number(event.target.value))}>
                      <option value={-1}>Choose Amounts</option>
                      {columns.map(column=><option value={column.index} key={column.index}>{column.label} {column.examples && ` · ${column.examples}`}</option>)}
                    </select>
                    <small className="amount-sample">{columns[amountColumn]?.examples}</small>
                  </label>
                  {matching ? <label className="import-field import-field-full">Update This Field
                    <select aria-label="Update This Field" value={matchField} onChange={event=>setMatchField(event.target.value as AmountField|'')}>
                      <option value="">Choose An Amount Type</option>
                      {amountFields.map(field=><option key={field.value} value={field.value}>{field.label}</option>)}
                    </select>
                    {matchField && <small>{matchField==='total'?'Replace only the monthly fee owed to Castle.':'Add or replace one payment received by Castle per property.'}</small>}
                  </label> : <label className="import-field">Save Amounts To<select aria-label="Save Amounts To" value={paymentChosen ? options.destination : ''} onChange={event => {setPaymentChosen(!!event.target.value);setOptions(current => ({ ...current, destination: event.target.value as ImportDestination }));}}>
                    <option value="">Choose Payment</option>
                    {destinations.filter(d => d.value !== 'total').map(d => <option value={d.value} key={d.value}>{paymentLabels[d.value]}</option>)}</select><small>Add or replace this payment.</small></label>}
                </>}
              </div>
              {!airbnb && <label className="import-checkbox import-sum-choice"><input type="checkbox" checked={options.sumDuplicates} onChange={event => setOptions(current => ({ ...current, sumDuplicates: event.target.checked }))} /><span><strong>Sum Duplicate Rows</strong><small>{matching?'Combine amounts per property.':'Combine all amounts into one payment.'}</small></span></label>}
              <details className="amount-raw" open={!matching || !preview}>
              <summary>View Original Rows</summary>
              <div className="import-section-heading"><h3>File Preview</h3><span>First {Math.min(sheet.rows.length, 8)} rows</span></div>
              {sheet.error ? <div className="import-alert" role="alert">{sheet.error}</div> : !sheet.rows.length ? <div className="import-empty">This worksheet is empty. Choose another worksheet.</div> : <div className="import-table-scroll import-source-scroll" role="region" aria-label="Spreadsheet Preview" tabIndex={0}><table className="import-table import-source-table"><thead><tr><th scope="col">Row</th>{columns.map(column => <th scope="col" key={column.index} className={column.index === amountColumn ? 'import-selected-column' : ''}>{columnLetter(column.index)}{column.index === nameColumn ? ' · Property' : column.index === amountColumn ? ' · Amount' : ''}</th>)}</tr></thead><tbody>{sheet.rows.slice(0, 8).map((row, index) => <tr key={index} className={options.headerRow === index ? 'import-header-preview' : ''}><th scope="row">{index + 1}{options.headerRow === index && <span className="import-header-tag">Header</span>}</th>{columns.map(column => <td key={column.index} title={cellText(row[column.index]?.value)}>{(row[column.index]?.formatted ?? cellText(row[column.index]?.value)) || '—'}</td>)}</tr>)}</tbody></table></div>}
              <p className="import-footnote">Format amounts like 1,234.56. {matching?'Blank amounts and summary rows are skipped. Zero replaces an amount.':'Listing names are optional.'}</p>
              </details>
            </div>
          </details>
          {matching && preview && <AmountMatches month={month} preview={preview} choices={choices} onChange={setChoices}/>}
        </>}

        {step === 3 && preview && <>
          <div className="import-review-heading">
            {matching ? <div>
              <h3>{matchLabel}</h3>
              <p>{preview.changes.length} {preview.changes.length===1?'property':'properties'} to update · {month.label}</p>
              <p>{activeFile.name} · {sheet.name} · {columns[amountColumn]?.label}</p>
            </div> : <div>
              <h3>{destination.propertyName}</h3>
              <p>{selectedProperty?'Existing Property':'New Property'} · {selectedProperty ? selectedProperty.manager || 'No Manager' : destination.manager}</p>
              <p>{fileCount} · {destinationLabel} · {hasAirbnbFiles ? (airbnbRecipient==='owner'?'Received By Owner':'Received By Castle') : paymentLabels[options.destination]}</p>
            </div>}
            {!matching && !bundleOnly&&<div><span>Expected Amount</span><strong>{selectedProperty && preview.changes.some(change=>change.kind==='setTotal') && <>{money(selectedProperty.totalCents)} → </>}{money(parseMoney(destination.total))}</strong></div>}
            <div><span>{matching && matchField==='total'?'Updated Fees':'Updated Payments'}</span><strong>{money(reviewTotal)}</strong></div>
            <button className="import-text-button" disabled={loading || saving} onClick={() => fileRef.current?.click()}>Change Files</button>
          </div>
          <div className="amount-review-note">
            <ShieldCheck size={18} aria-hidden="true"/>
            <div><strong>{preview.readyCount} Ready · {preview.skippedCount} Skipped</strong>
              {airbnb ? <p>The total excludes payout bundles.</p> : options.sumDuplicates && <p>Each property’s combined amount counts once.</p>}
            </div>
          </div>
          {(preview.invalidCount > 0 || preview.unmatchedCount > 0) && <div className="import-warning">Go back to fix invalid or unmatched rows.</div>}
          <div className="import-section-heading"><h3>Review Changes</h3><label className="import-filter-label">Show<select value={rowFilter} onChange={event => { setRowFilter(event.target.value); setPage(0); }}><option value="all">All Rows</option><option value="ready">Ready</option><option value="unmatched">Unmatched</option><option value="invalid">Need Attention</option><option value="skipped">Skipped</option></select></label></div>
          <div className="import-table-scroll import-review-scroll" role="region" aria-label="Payment Changes" tabIndex={0}>
            <table className="import-table import-review-table">
              <thead><tr><th scope="col">File / Row</th><th scope="col">Property / Source</th><th scope="col" className="import-numeric">Current</th><th scope="col" className="import-numeric">File Amount</th><th scope="col" className="import-numeric">New Amount</th>{airbnb && <><th scope="col">Payout Date</th><th scope="col" className="import-numeric">Bundle</th><th scope="col">Bank Details</th></>}<th scope="col">Result</th></tr></thead>
              <tbody>{pageRows.map((row, index) => <tr key={`${row.fileIndex}-${row.sourceRow}-${index}`}>
                <td className="import-muted">{row.fileName}<small>Row {row.sourceRow}</small></td>
                <td><strong>{row.propertyName || row.name || 'No property name'}</strong>{row.propertyName && row.propertyName !== row.name && <small>{row.name}</small>}</td>
                <td className="import-numeric">{row.currentCents == null ? '—' : money(row.currentCents)}</td>
                <td className="import-numeric">{row.amountCents === undefined ? row.originalAmount || '—' : money(row.amountCents)}</td>
                <td className="import-numeric">{row.proposedCents === undefined ? '—' : money(row.proposedCents)}</td>
                {airbnb && <><td>{row.payoutDate || '—'}{row.payoutDate&&<small>{mappings[row.fileIndex].arrival >= 0?'Arriving By Date':'Payout Row Date'}</small>}</td><td className="import-numeric">{row.bundleCents === undefined ? '—' : money(row.bundleCents)}</td><td>{row.bankDetails || 'Not specified'}<small>{airbnbRecipient==='owner'?'Received By Owner':'Received By Castle'}</small></td></>}
                <td><span className={`import-status import-status-${row.status}`}>{row.status === 'invalid' ? "Needs Attention" : row.status === 'unmatched' ? 'Unmatched' : row.status === 'skipped' ? 'Skipped' : 'Ready'}</span><small className="import-row-reason">{row.reason}</small></td>
              </tr>)}{!pageRows.length && <tr><td colSpan={airbnb ? 9 : 6} className="import-empty">No rows in this view.</td></tr>}</tbody>
            </table>
          </div>
          <div className="import-pagination"><span>{visibleRows.length ? `${activePage * PAGE_SIZE + 1}–${Math.min((activePage + 1) * PAGE_SIZE, visibleRows.length)} of ${visibleRows.length} rows` : '0 rows'}</span><div><button className="import-icon-button" aria-label="Previous preview page" disabled={activePage === 0 || saving} onClick={() => setPage(activePage - 1)}><ArrowLeft size={17} /></button><span>{activePage + 1} / {pageCount}</span><button className="import-icon-button" aria-label="Next preview page" disabled={activePage >= pageCount - 1 || saving} onClick={() => setPage(activePage + 1)}><ArrowRight size={17} /></button></div></div>
        </>}
        </div>
      </div>

      <footer className="import-footer">
        <button className="import-button import-button-secondary" onClick={() => { if (step === 1) onClose(); else { setStep(step - 1); setError(''); } }} disabled={saving || loading}>{step === 1 ? 'Cancel' : <><ArrowLeft size={16} aria-hidden="true" />Back</>}</button>
        {step===2&&<>
          <p className="import-next-hint" id="import-next-hint" role="status" data-ready={!reviewBlocked}>
            {reviewBlocked?<Info size={16} aria-hidden="true"/>:<CheckCircle2 size={16} aria-hidden="true"/>}
            {reviewBlocked?reviewHint:'Ready For Review'}
          </p>
          <button className="import-button import-button-primary" aria-describedby="import-next-hint" disabled={reviewBlocked} onClick={() => { setStep(3); setPage(0); setRowFilter(matching && preview?.readyCount && preview.skippedCount ? 'ready' : 'all'); }}>Review Import <ArrowRight size={16} aria-hidden="true" /></button>
        </>}
        {step===3&&<>
          <p className="import-next-hint" id="import-confirm-hint" role="status">{preview?.changes.length?`Confirm to update ${month.label}.`:'Nothing new to import.'}</p>
          <button className="import-button import-button-primary" aria-describedby="import-confirm-hint" onClick={() => void applyImport()} disabled={saving || reviewBlocked || !preview?.changes.length}>{saving ? 'Saving Import…' : 'Confirm Import'}<Check size={17} aria-hidden="true" /></button>
        </>}
      </footer>
    </dialog>, document.body,
  );
}

export default ImportWizard;
