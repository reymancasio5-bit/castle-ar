import Listings from './ListingsPage';
import {listingSuggestions} from './listings.ts';
import BundleMatching from './BundleMatching';
import {RetainedWorkspace,useBackgroundForm} from './BackgroundWork';
import FormWindowControls from './FormWindowControls';
import {BookOpen, Building, HousePlus, Settings2, type LucideIcon} from 'lucide-react';
import {openBackgroundPanel} from './background-panels';
import {createSaveQueue} from './save-queue';
import {runProgress} from './operation-progress';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { MessageSquareText, UserRound, Users, ArrowDownLeft, ArrowDownToLine, ArrowRight, ArrowUpRight, Building2, CalendarDays, Check, CheckCheck, CheckCircle2, ChevronDown, ChevronRight, ClipboardCheck, Clock3, ExternalLink, FileSpreadsheet, LayoutDashboard, Loader2, Menu, Plus, RefreshCw, Search, ShieldCheck, Trash2, Upload, Wallet, WalletCards, X } from 'lucide-react';
import type { AccountManager, Change, Month, OwnerTransfer, Payment, Property, Snapshot } from './types';
import { balance, collected, money, overpaid, parseMoney, portfolioTotals, propertyAmounts, propertyStatus, systemStatus } from './domain';
import { paymentDraftToFields, type PaymentDraft } from './editor';
import BankReport from './BankReport';
import {propertyBanks} from './bank-details.ts';
import {reconciliationRows, type SystemCheckFilter, type DaisyCheckFilter} from './reconciliation-filters.ts';
import { exportWorkbook } from './excel';
import ImportWizard from './ImportWizard';
import BankStatementImport from './BankStatementImport';
import FollowUps from './FollowUps';
import {followUpStatuses} from './follow-ups';
import type {FollowUpStatus} from './types';
import AccountManagers from './AccountManagers';
import PropertyOwners from './PropertyOwners';
import ManagerSelect from './ManagerSelect';
import TeamMenu from './TeamMenu';
import WorkflowGuide from './WorkflowGuide';
import UserSettings from './UserSettings';
import { Presence, useExiting } from './Presence';
import { loadPreferences, savePreferences, formatPaymentDate, type Preferences, type View, type StatusFilter } from './preferences';
import './styles.css';
import './property-table.css';
import CastleMark from './CastleMark';
import {useConfirmation} from './Confirmation';
import CastleAssistant from './CastleAssistant';
import type {AssistantRequest,AssistantReply} from './assistant-types';
import CastleWordmark from './CastleWordmark';
import './branding.css';
import {createRecordSync} from './record-sync.ts';
import {saveRebuiltImport} from './import-save.ts';
import {prepareRecordChanges,RecordConflict} from './record-save.ts';
import {loadWorkspaceLocation,saveWorkspaceLocation} from './workspace-location.ts';

type Api = { read: () => Promise<Snapshot>; save: (revision: string, changes: Change[]) => Promise<Snapshot>; assistant?:(request:AssistantRequest,onProgress?:(label:string)=>void)=>Promise<AssistantReply> };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';
const formatAmount = (amount: number | null) => amount === null ? '' : (amount / 100).toFixed(2);
function parseLandlordAmount(value:string) {
  const cents=parseMoney(value)??0;
  if(cents<0)throw new Error('Enter a landlord amount of zero or more.');
  return cents;
}

function LandlordPayout({property, mobile=false}: {property: Property; mobile?: boolean}) {
  const {payToLandlord, airbnbReturned} = propertyAmounts(property);
  if (!payToLandlord) return mobile ? null : <>—</>;
  const amount = <>
    {money(payToLandlord)}{' '}
    {airbnbReturned > 0 && <small className="landlord-return">
      {payToLandlord === airbnbReturned ? 'Returned' : `Includes ${money(airbnbReturned)} Returned`}
    </small>}
  </>;
  return mobile ? <p className="mobile-bank-details"><strong>Pay To Landlord</strong> {amount}</p> : amount;
}

function LandlordAmountField({value,onChange,disabled,returned=0}:{value:string;onChange:(value:string)=>void;disabled:boolean;returned?:number}) {
  const hint=useId();
  return <div className="landlord-field">
    <label>Pay To Landlord
      <input inputMode="decimal" aria-describedby={hint} placeholder={returned ? formatAmount(returned) : "Optional"} value={value} onChange={event=>onChange(event.target.value)} disabled={disabled}/>
    </label>
    <p id={hint} className="field-help">{returned
      ? `The total already includes the ${money(returned)} Airbnb return. Enter a higher total only if Castle paid the landlord more.`
      : 'Record the amount Castle pays the landlord. This leaves collections and AR unchanged. Clear the field or enter zero to remove it.'}</p>
  </div>;
}

const hasPayment = (payment: Payment) => payment.amountCents !== null || payment.bundleCents !== null || payment.bankCents !== null;
function PaymentStatus({property}: {property: Property}) {
  const status = propertyStatus(property);
  const tone = status === 'Partially Paid' ? 'partial' : status.toLowerCase();
  return <>
    <span className={`status-badge ${tone}`}><span />{status}</span>
    {status === 'Overpaid' && <strong className="credit-value">{money(overpaid(property))}</strong>}
  </>;
}

export default function App({ api, configured }: { api: Api; configured: boolean }) {
  const confirmConcurrentChange=useConfirmation();
  const [preferences, setPreferences] = useState(loadPreferences);
  const [initialLocation]=useState(()=>loadWorkspaceLocation({view:preferences.defaultView,monthId:'',search:'',manager:preferences.defaultManager,status:preferences.defaultStatus},typeof window==='undefined'?'':window.location.search));
  const [syncError,setSyncError]=useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const revisionSnapshots=useRef(new Map<string,Snapshot>());
  if(snapshot){revisionSnapshots.current.set(snapshot.revision,snapshot);if(revisionSnapshots.current.size>100)revisionSnapshots.current.delete(revisionSnapshots.current.keys().next().value!);}
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [readError,setReadError]=useState('');
  const [notice, setNotice] = useState('');
  const [monthId, setMonthId] = useState(initialLocation.monthId);
  const [view, setView] = useState<View>(initialLocation.view);
  const [search, setSearch] = useState(initialLocation.search);
  const [manager, setManager] = useState(initialLocation.manager);
  const [selectedStatus, setStatus] = useState<StatusFilter>(initialLocation.status);
  const status = view === 'properties' && (selectedStatus === 'paid' || selectedStatus === 'overpaid') ? 'all' : selectedStatus;
  const [followUpFilter,setFollowUpFilter]=useState<FollowUpStatus|'all'>('all');
  useEffect(()=>{setFollowUpFilter('all');},[monthId,view]);
  const [systemFilter,setSystemFilter]=useState<SystemCheckFilter>('all');
  const [daisyFilter,setDaisyFilter]=useState<DaisyCheckFilter>('all');
  const [selected, setSelected] = useState<Property | null>(null);
  const [adding, setAdding] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importListing,setImportListing]=useState<(Pick<Property,'name'|'manager'> & {total?:string})|undefined>();
  const [bankImportOpen,setBankImportOpen]=useState(false);
  const [spreadsheetFile,setSpreadsheetFile]=useState<File|undefined>();
  const [bankFile,setBankFile]=useState<File|undefined>();
  const [bankOwnerTransfer,setBankOwnerTransfer]=useState<OwnerTransfer|undefined>();
  const [mobileNav, setMobileNav] = useState(false);
  const [bankReportOpen,setBankReportOpen]=useState(false);
  const [exporting, setExporting] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [followUpDirty, setFollowUpDirty] = useState(false);
  const [savingRecords, setSavingRecords] = useState(false);
  const saveQueue=useMemo(()=>createSaveQueue(count=>setSavingRecords(count>0)),[]);
  const dirtyWorkspaces=useRef(new Set<string>());
  const [selectedMonth,setSelectedMonth]=useState<Month|null>(null);
  const [selectedRevision,setSelectedRevision]=useState('');
  const [addingMonth,setAddingMonth]=useState<Month|null>(null);
  const [addingRevision,setAddingRevision]=useState('');
  const [importMonth,setImportMonth]=useState<Month|null>(null);
  const [bankMonth,setBankMonth]=useState<Month|null>(null);
  const syncRef=useRef<ReturnType<typeof createRecordSync<Snapshot>>|null>(null);
  const broadcastRef=useRef<BroadcastChannel|null>(null);
  const refreshPaused=followUpDirty||savingRecords||!!selected||adding||importOpen||bankImportOpen||settingsOpen||bankReportOpen;
  const pauseRefresh=()=>syncRef.current?.setPaused(true);
  const workspaceKey=view+':'+(view==='listings'?'all':monthId);
  const followUpEditing = useCallback((editing: boolean) => {
    if(editing){syncRef.current?.setPaused(true);dirtyWorkspaces.current.add(workspaceKey);}
    else dirtyWorkspaces.current.delete(workspaceKey);
    setFollowUpDirty(dirtyWorkspaces.current.size>0);
  }, [workspaceKey]);
  const load=useCallback(async()=>{setError('');await syncRef.current?.refresh();},[]);
  useEffect(()=>{
    const sync=createRecordSync<Snapshot>({read:api.read,apply:next=>{setSnapshot(previous=>previous?.revision===next.revision?previous:next);setSyncError('');},loading:setLoading,error:(message,background)=>{if(background)setSyncError(message);else setReadError(message);}});
    syncRef.current=sync;setSnapshot(null);setError('');setReadError('');setSyncError('');void sync.refresh();
    const refresh=()=>{if(document.visibilityState==='visible')void sync.refresh(true);};
    let timer:number|undefined,channel:BroadcastChannel|null=null;
    if(configured){
      timer=window.setInterval(refresh,15000);
      window.addEventListener('focus',refresh);window.addEventListener('online',refresh);document.addEventListener('visibilitychange',refresh);
      try{channel=new BroadcastChannel('castle-records-updated');channel.onmessage=refresh;broadcastRef.current=channel;}catch{/* Polling still works without cross-tab messaging. */}
    }
    return ()=>{sync.dispose();if(timer!==undefined)window.clearInterval(timer);window.removeEventListener('focus',refresh);window.removeEventListener('online',refresh);document.removeEventListener('visibilitychange',refresh);channel?.close();broadcastRef.current=null;};
  },[api,configured]);
  useLayoutEffect(()=>{syncRef.current?.setPaused(refreshPaused);},[refreshPaused]);
  useEffect(()=>{
    saveWorkspaceLocation({view,monthId,search,manager,status});
    const url=new URL(window.location.href);
    if(url.searchParams.has('view')&&url.searchParams.get('view')!==view){url.searchParams.set('view',view);window.history.replaceState(window.history.state,'',url);}
  },[view,monthId,search,manager,status]);
  useEffect(()=>{
    if(snapshot?.months.length&&!snapshot.months.some(m=>m.id===monthId))setMonthId(snapshot.months[0].id);
  },[snapshot,monthId]);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(''), 6500); return () => window.clearTimeout(timer); }, [notice]);
  const month = snapshot?.months.find(item => item.id === monthId) ?? snapshot?.months[0];
  const landlordSupported=snapshot?.payToLandlordSchema===1;
  const properties = (month?.properties ?? []).filter(property=>!property.bundleOnly);
  const managers = [...new Set(properties.map(property => property.manager).filter(Boolean))].sort();
  const managerRecords = snapshot?.managers ?? [];
  const allManagers = [...new Set(snapshot?.months.flatMap(item => item.properties.map(property => property.manager).filter(Boolean)) ?? [])].sort();
  const shortDate = (date: string) => formatPaymentDate(date, preferences.dateFormat);
  const filtered = properties.filter(property => {
    const matchesSearch = `${property.name} ${property.manager}`.toLowerCase().includes(search.toLowerCase().trim());
    const matchesManager = manager === 'all' || property.manager === manager;
    const matchesStatus = status === 'all' || (status === 'outstanding' && balance(property) > 0) || (status === 'paid' && propertyStatus(property) === 'Paid') || (status === 'overpaid' && overpaid(property) > 0) || (status === 'unverified' && property.payments.some(payment => hasPayment(payment) && !payment.verifiedByDaisy));
    return matchesSearch && matchesManager && matchesStatus;
  });
  const {total,received,outstanding,excess,covered,progress,airbnbReturned,dueCount:outstandingPropertyCount,creditCount} = portfolioTotals(properties);
  const showLandlord = landlordSupported || airbnbReturned > 0;
  const visibleTotals = portfolioTotals(filtered);
  const propertyCount=view==='properties'?outstandingPropertyCount:properties.length;
  const followUpProperties=filtered.filter(p=>balance(p)>0&&(followUpFilter==='all'||(p.followUp?.status??'not_contacted')===followUpFilter));
  const paymentRows=reconciliationRows(filtered,systemFilter,daisyFilter);
  const payments = properties.flatMap(property => property.payments).filter(hasPayment);
  const unverified = payments.filter(payment => !payment.verifiedByDaisy).length;
  const verified = payments.length - unverified;
  const channelTotals = (['Airbnb', 'Vrbo', 'Owner'] as const).map(type => ({ type, cents: properties.reduce((sum, property) => sum + property.payments.filter(payment => payment.type === type && payment.receivedBy!=='owner').reduce((subtotal, payment) => subtotal + (payment.amountCents ?? 0), 0), 0) }));

  async function saveChanges(revision: string, changes: Change[], prepare?: (latest: Snapshot) => Change[]) {
    if(snapshot?.listingSchema!==1&&changes.some(c=>c.kind==='saveListing'))throw new Error('Update the Apps Script deployment before saving listings.');
    if(snapshot?.ownerSchema!==1&&changes.some(c=>c.kind==='saveOwner'||c.kind==='importOwnerTransfer'))throw new Error('Update the Apps Script deployment before saving owners or owner payments.');
    if (snapshot?.managerSchema !== 1 && changes.some(c => ['deleteManager','saveManager','saveTask','addManagerUpdate','updateFollowUp','addProperty'].includes(c.kind))) throw new Error('Update the Apps Script deployment before saving manager assignments or records.');
    if(snapshot?.bankDetailsSchema!==1&&changes.some(c=>c.kind==='updatePayment'?c.fields.bankDetails!==undefined:c.kind==='appendPayments'?c.payments.some(p=>p.bankDetails!==undefined):c.kind==='addProperty'?[...(c.initialPayments??[]),...(c.additionalPayments??[])].some(p=>p.bankDetails!==undefined):false))throw new Error('Update the Apps Script deployment before importing bank details.');
    if(snapshot?.recordEditingSchema!==1&&changes.some(c=>['updateProperty','deleteProperty','deletePayment'].includes(c.kind)||(c.kind==='updatePayment'&&c.fields.type!==undefined)))throw new Error('Update the Apps Script deployment before editing or deleting records.');
    if(snapshot?.bundleMatchingSchema!==1&&changes.some(c=>c.kind==='addProperty'&&c.bundleOnly))throw new Error('Update the Apps Script deployment before saving bundle-only imports.');
    const original=revisionSnapshots.current.get(revision);
    const submitted=structuredClone(changes);
    pauseRefresh();
    return runProgress('Saving Records',async report=>{
      report({label:'Waiting for earlier saves to finish.'});
      return saveQueue.enqueue(async()=>{
      if(!prepare&&!original)throw new Error('The original editing session is no longer available. Your draft is kept; reopen this record before saving.');
      const rebuild=prepare??(async(latest:Snapshot)=>{
        try{return prepareRecordChanges(original!,submitted,latest);}
        catch(error){
          if(!(error instanceof RecordConflict))throw error;
          const accepted=await new Promise<boolean>(resolve=>{
            report({label:'Someone else edited the same fields.',review:()=>{
              report({label:'Waiting for your decision.'});
              void confirmConcurrentChange({title:'Review Concurrent Changes',message:error.message+'\n\nSave your changes to these fields? Other users’ changes to different fields will be kept.',confirmLabel:'Save My Changes'}).then(resolve,()=>resolve(false));
            }});
          });
          if(!accepted)throw new Error('Save cancelled. Your edits are kept so you can review or adjust them.');
          return prepareRecordChanges(original!,submitted,latest,true);
        }
      });
      const next = await saveRebuiltImport(api,rebuild,undefined,'Other users are still saving. Your edits are kept; try saving again in a moment.',report);
      syncRef.current?.acceptSaved(next);
      try{broadcastRef.current?.postMessage({revision:next.revision});}catch{/* Other tabs still refresh on their timer. */}
      },JSON.stringify({revision,changes:submitted}));
    },undefined,configured?'save':'preview');
  }
  function openProperty(property: Property) { if(selected){openBackgroundPanel(selected.name);return;} pauseRefresh();setSelectedMonth(snapshot?.months.find(m=>m.properties.some(p=>p.id===property.id))??month??null);setSelectedRevision(snapshot?.revision??''); setSelected(property); }
  function openBankImport(targetMonth=month,file?:File,transfer?:OwnerTransfer) { if(bankImportOpen){if((file&&file!==bankFile)||(transfer&&transfer.id!==bankOwnerTransfer?.id))setNotice('A bank import is already open. Finish or close it before opening another transaction.');openBackgroundPanel('Import Bank Statement');return;} setBankMonth(targetMonth??null);setBankFile(file);setBankOwnerTransfer(transfer);pauseRefresh(); setBankImportOpen(true); }
  function openImport(targetMonth=month,file?:File,listing?:Pick<Property,'name'|'manager'> & {total?:string}) { if(importOpen){openBackgroundPanel('Import Spreadsheets');return;} setImportMonth(targetMonth??null);setImportListing(listing);setSpreadsheetFile(file);pauseRefresh(); setImportOpen(true); }
  function navigate(next: View) { setView(next); setSystemFilter('all'); setDaisyFilter('all'); setMobileNav(false); setStatus(preferences.defaultStatus); setSearch(''); }
  function updatePreferences(next: Preferences) {
    const persisted = savePreferences(next);
    setPreferences(next);
    setView(next.defaultView);
    setManager(next.defaultManager);
    setStatus(next.defaultStatus);
    setSearch('');
    setSettingsOpen(false);
    setNotice(persisted ? 'Your preferences are saved in this browser.' : 'Preferences applied for this session. Your browser could not save them.');
  }
  async function download() {
    if (!snapshot || !month) return;
    setExporting(true); setError('');
    try { await exportWorkbook(snapshot, month.id); setNotice('Monthly workbook downloaded.'); }
    catch (e) { setError(errorText(e)); }
    finally { setExporting(false); }
  }

  return <div className="app-shell" data-density={preferences.density}>
    <Presence present={mobileNav}>{exiting => <button className="nav-scrim" data-exiting={exiting} aria-label="Close navigation" onClick={() => setMobileNav(false)} disabled={exiting} />}</Presence>
    <aside className={`sidebar ${mobileNav ? 'is-open' : ''}`}>
      <a className="brand" href="#overview" onClick={event => { event.preventDefault(); navigate('overview'); }} aria-label="Castle Overview"><CastleWordmark/></a>
      <nav aria-label="Main navigation" >
        <button className={view === 'overview' ? 'nav-item active' : 'nav-item'} onClick={() => navigate('overview')}><LayoutDashboard size={19} /><span>Overview</span>{view === 'overview' && <span className="nav-active-dot" />}</button>
        <button className={view === 'bundles' ? 'nav-item active' : 'nav-item'} onClick={() => navigate('bundles')}><Wallet size={19}/><span>Bundle Matching</span></button>
        <button className={view === 'properties' ? 'nav-item active' : 'nav-item'} onClick={() => navigate('properties')}><MessageSquareText size={19} /><span>Follow-Ups</span><span className="nav-count">{outstandingPropertyCount}</span></button>
        <button className={view === 'reconciliation' ? 'nav-item active' : 'nav-item'} onClick={() => navigate('reconciliation')}><ClipboardCheck size={19} /><span>Reconciliation</span>{unverified > 0 && <span className="nav-count">{unverified}</span>}</button>
        <button className={view === 'managers' ? 'nav-item active' : 'nav-item'} onClick={() => navigate('managers')}><Users size={19}/><span>Account Managers</span></button>
        <button className={view === 'owners' ? 'nav-item active' : 'nav-item'} onClick={() => navigate('owners')}><UserRound size={19}/><span>Property Owners</span></button>
        <button className={view === 'listings' ? 'nav-item active' : 'nav-item'} onClick={() => navigate('listings')}><Building2 size={19}/><span>Listings</span></button>
      </nav>
      <div style={{ marginTop: 'auto' }} ><TeamMenu onSettings={() => setSettingsOpen(true)} onHelp={() => setHelpOpen(true)} /></div>
    </aside>
    <div className="main-shell">
      <header className="topbar"><div className="breadcrumbs"><button className="icon-button mobile-menu" aria-label="Open navigation" aria-expanded={mobileNav} onClick={() => setMobileNav(!mobileNav)}><Menu size={22} /></button><span>Workspace</span><ChevronRight size={14} /><strong>{view === 'listings' ? 'Listings' : view === 'owners' ? 'Property Owners' : view === 'bundles' ? 'Bundle Matching' : view === 'managers' ? "Account Managers" : view === 'overview' ? 'Overview' : view === 'properties' ? "Follow-Ups" : 'Reconciliation'}</strong></div><div className="topbar-right"><span className={`connection-indicator ${configured ? 'connected' : ''}`}><span />{configured ? 'Google Sheets Connected · Auto-Refresh On' : "Preview Workspace"}</span><span className="topbar-divider" /><span className="top-avatar" title="Shared Castle Workspace"><CastleMark/></span></div></header>
      <main>
        {!configured && <div className="preview-banner"><span><FileSpreadsheet size={16} /><strong>Preview Data</strong><span className="preview-copy"> · contact your workspace administrator for shared records</span></span></div>}
        <section className="page-heading"><div><div className="eyebrow">YOUR PORTFOLIO, AT A GLANCE</div><h1>{view === 'listings' ? 'Listings' : view === 'owners' ? 'Property Owners' : view === 'bundles' ? 'Bundle Matching' : view === 'managers' ? "Account Managers" : view === 'overview' ? "Monthly Overview" : view === 'properties' ? "Property Follow-Ups" : "Payment Reconciliation"}</h1><p>{view === 'listings' ? 'Manage every property, assign its owner and account manager, and add monthly records when needed.' : view === 'owners' ? 'Map property owners and apply their bank payments to outstanding balances.' : view === 'bundles' ? 'Confirm Airbnb payouts against your bank deposits.' : view === 'managers' ? 'One place for assigned listings, tasks, and team updates.' : view === 'overview' ? 'A clear picture of what’s collected and what’s coming in.' : view === 'properties' ? 'Track owner conversations, assign managers, and keep the next step clear.' : 'Match bank deposits and review your monthly payments.'}</p></div><div className="heading-actions">{view!=='listings'&&<div className="month-select"><CalendarDays size={17} /><select aria-label="Reporting Month" value={month?.id ?? ''} disabled={!snapshot?.months.length} onChange={event => { setMonthId(event.target.value); setManager(preferences.defaultManager); setStatus(preferences.defaultStatus); setSearch(''); }}>{snapshot?.months.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}{!snapshot?.months.length && <option value="">Reporting Month</option>}</select><ChevronDown size={14} /></div>}<button className="icon-button sync-button" onClick={() => void load()} disabled={loading || refreshPaused} aria-label="Refresh Records" title="Refresh Records"><RefreshCw size={18} className={loading ? 'spin' : ''} /></button></div></section>
        {syncError&&<div className="error-banner" role="status"><span>Automatic refresh could not connect. Showing your last loaded data; retrying automatically.</span><button disabled={refreshPaused||loading} onClick={()=>void load()}>Retry <RefreshCw size={14}/></button></div>}
        {(error||readError) && <div className="error-banner" role="alert"><span>{error||readError}</span><button  onClick={() => void load()}>Retry <RefreshCw size={14} /></button></div>}
        <RetainedWorkspace activeKey={workspaceKey} retainKeys={[...dirtyWorkspaces.current]}>{loading && !snapshot ? <div className="loading-state" role="status"><Loader2 size={28} className="spin" /><h2>Loading your portfolio</h2><p>Getting the latest monthly records…</p></div> : !snapshot ? <div className="empty-state"><FileSpreadsheet size={34} /><h2>Your records couldn’t be loaded</h2><p>Check your connection and try again.</p><button className="button primary" onClick={() => void load()}>Try again</button><p>If this continues, contact your workspace administrator.</p></div> : view === 'listings' ? <Listings snapshot={snapshot} monthId={month?.id??''} onDirtyChange={followUpEditing} onSave={saveChanges} onImport={(listing,targetMonth,options)=>openImport(targetMonth,undefined,{name:listing.name,...options})}/> : view === 'owners' ? <PropertyOwners snapshot={snapshot} monthId={month?.id??''} onDirtyChange={followUpEditing} onSave={(revision,change)=>saveChanges(revision,[change])} onOpenListing={openProperty} onBankImport={()=>openBankImport()} onAllocateReceipt={transfer=>openBankImport(month??snapshot.months.find(item=>item.id===transfer.monthId),undefined,transfer)}/> : view === 'managers' ? <AccountManagers snapshot={snapshot} monthId={month?.id??''} onDirtyChange={followUpEditing} onSave={(revision,change)=>saveChanges(revision,[change])} onOpenListing={(id,property)=>{setMonthId(id);setManager('all');setStatus('all');setSearch(property.name);setView(property.bundleOnly?'bundles':'properties');if(property.bundleOnly)openProperty(property);}}/> : !month ? <div className="empty-state"><CalendarDays size={34} /><h2>No monthly records yet</h2><p>Add a monthly tab in your connected Google Sheet, then refresh.</p><button className="button secondary" onClick={() => void load()}><RefreshCw size={16} />Refresh Records</button></div> : view === 'bundles' ? <BundleMatching key={month.id} month={month} onImport={openImport} onBankImport={openBankImport} onOpen={openProperty} onExport={()=>void download()}/> : <>
          <section className="metrics with-credits" aria-label="Monthly Totals">
            <Metric title="Total Expected" value={money(total)} detail={`${properties.length} ${properties.length === 1 ? 'property' : 'properties'} this month`} icon={<Wallet size={19} />} />
            <Metric title="Amount Collected" value={money(received)} detail={`${progress}% of charges covered`} icon={<ArrowDownLeft size={20} />} tone="green" adornment={<span className="metric-mini-bar"><span style={{ width: `${progress}%` }} /></span>} />
            <Metric title="Outstanding Balance" value={money(outstanding)} detail={`${outstandingPropertyCount} ${outstandingPropertyCount === 1 ? 'property' : 'properties'} with a balance`} icon={<Clock3 size={19} />} tone="amber" />
            <Metric title="Overpaid" value={money(excess)} detail={`${creditCount} ${creditCount === 1 ? 'property' : 'properties'} with credit`} icon={<WalletCards size={19} />} tone="credit" />
            <Metric title="Awaiting Verification" value={String(unverified).padStart(2, '0')} detail={`${verified} of ${payments.length} payments verified by Daisy`} icon={<ShieldCheck size={19} />} tone="blue" adornment={<span className="metric-caption">PAYMENTS</span>} />
          </section>
          <div className={`content-layout ${view !== 'overview' ? 'full-width' : ''}`}>
            <section className="records-panel panel">
              <div className="panel-heading"><div><h2>{view === 'reconciliation' ? "Payment Register" : view === 'properties' ? "Owner Follow-Ups" : "Property Overview"}<span className="count-pill">{propertyCount}</span></h2><p>{view === 'reconciliation' ? paymentRows.some(({payment})=>payment.type==='Owner'&&payment.bundleCents!==null) ? 'Owner bundles show the full deposit. Each property receives credit only for its share.' : 'Compare payout bundles with bank deposits.' : view === 'properties' ? 'Update the status, notes, and manager for each property.' : `Track collections across your ${month.label} portfolio.`}</p></div><div className="panel-actions" ><button className="button secondary compact" onClick={()=>{if(adding){openBackgroundPanel('Add Property');return;}pauseRefresh();setAddingMonth(month??null);setAddingRevision(snapshot?.revision??'');setAdding(true);}}><Plus size={16}/><span>Add Property</span></button><button className="button secondary compact" onClick={()=>openImport()}><Upload size={15} /><span>Import Excel</span></button><button className="button primary compact" onClick={()=>openBankImport()}><Upload size={16} /><span>Import Bank Statement</span></button></div></div>
              <div className="record-tabs" aria-label="Filter property records">
                <button className={status === 'all' ? 'selected' : ''} onClick={() => setStatus('all')}>All Properties <span>{propertyCount}</span></button>
                <button className={status === 'outstanding' ? 'selected' : ''} onClick={() => setStatus('outstanding')}>Outstanding <span>{outstandingPropertyCount}</span></button>
                {view !== 'properties' && <>
                  <button className={status === 'paid' ? 'selected' : ''} onClick={() => setStatus('paid')}>Paid</button>
                  <button className={status === 'overpaid' ? 'selected' : ''} onClick={() => setStatus('overpaid')}>Overpaid <span>{creditCount}</span></button>
                </>}
                {view === 'reconciliation' && <span className="payment-row-count" role="status">{paymentRows.length} payment rows</span>}{view==='properties'&&<span className="payment-row-count follow-up-row-count"><span role="status">{followUpProperties.length} properties</span><button type="button" className="fu-manage-link" onClick={()=>navigate('managers')}>Manage Managers</button></span>}
              </div>
              <div className={view === 'reconciliation' ? 'filter-row reconciliation-filter-row' : view==='properties'?'filter-row follow-up-filter-row':'filter-row'} ><label className="search-field"><Search size={17} /><input type="search" placeholder="Search properties…" aria-label="Search properties" value={search} onChange={event => setSearch(event.target.value)} /></label><div className="select-field"><select aria-label="Filter by manager" value={manager} onChange={event => setManager(event.target.value)}><option value="all">All Managers</option>{manager !== 'all' && !managers.includes(manager) && <option value={manager}>{manager} (no records this month)</option>}{managers.map(item => <option key={item} value={item}>{item}</option>)}</select><ChevronDown size={14} /></div><div className="select-field status-select"><select aria-label="Filter by status" value={status} onChange={event => setStatus(event.target.value as StatusFilter)}><option value="all">All Statuses</option><option value="outstanding">Outstanding</option>{view!=='properties'&&<><option value="paid">Paid</option><option value="overpaid">Overpaid</option></>}<option value="unverified">Needs Verification</option></select><ChevronDown size={14} /></div>{view==='properties'&&<div className="select-field"><select aria-label="Filter by follow-up status" value={followUpFilter} onChange={e=>setFollowUpFilter(e.target.value as FollowUpStatus|'all')}><option value="all">Follow-up: All</option>{followUpStatuses.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}</select><ChevronDown size={14}/></div>}{view === 'reconciliation' && <><div className="select-field"><select aria-label="Filter by system check" value={systemFilter} onChange={e=>setSystemFilter(e.target.value as SystemCheckFilter)}><option value="all">System: All</option><option value="Matched">System: Matched</option><option value="Mismatch">System: Mismatch</option><option value="Pending">System: Pending</option><option value="Owner Received">Owner Received</option></select><ChevronDown size={14}/></div><div className="select-field"><select aria-label="Filter by Daisy check" value={daisyFilter} onChange={e=>setDaisyFilter(e.target.value as DaisyCheckFilter)}><option value="all">Daisy: All</option><option value="verified">Daisy: Verified</option><option value="pending">Daisy: Pending</option></select><ChevronDown size={14}/></div></>}</div>
              {view === 'properties' ? <div inert={loading} aria-busy={loading}><FollowUps key={month.id} properties={followUpProperties} managers={managerRecords} revision={snapshot.revision} onDirtyChange={followUpEditing} onOpen={openProperty} onSave={async (revision, change) => { await saveChanges(revision, [change]); }} /></div> : (filtered.length === 0 || (view === 'reconciliation' && paymentRows.length === 0)) ? <div className="empty-state compact-empty"><Search size={28} /><h3>{properties.length ? 'No matching properties' : 'Your first property starts here'}</h3><p>{properties.length ? 'Try a different search or clear your filters.' : 'Import an Excel file to start tracking monthly collections.'}</p><button className="button secondary" onClick={() => { if (!properties.length) openImport(); else { setSearch(''); setManager('all'); setStatus('all'); setSystemFilter('all'); setDaisyFilter('all'); } }}>{properties.length ? "Clear Filters" : "Import Excel"}</button></div> : view === 'reconciliation' ? <div className="table-scroll"><table className="reconciliation-table"><thead><tr><th>Property / payment</th><th className="number">Received</th><th>Payout Date</th><th className="number">Bundle</th><th className="number">Bank Deposit</th><th>System Check</th><th>Daisy Check</th><th><span className="sr-only">Open</span></th></tr></thead><tbody>{paymentRows.map(({property,payment,index}) => <tr key={payment.id}><td><button className="table-property-button" onClick={() => openProperty(property)}><strong>{property.name}</strong><span>{payment.type} {payment.type === 'Airbnb' ? index + 1 : ''}</span></button></td><td className="number">{money(payment.amountCents)}</td><td>{shortDate(payment.payoutDate)}</td><td className="number">{money(payment.bundleCents)}</td><td className="number">{money(payment.bankCents)}</td><td><SystemBadge payment={payment} /></td><td><span className={`verification-label ${payment.verifiedByDaisy ? 'verified' : ''}`}>{payment.verifiedByDaisy ? <CheckCheck size={14} /> : <Clock3 size={14} />}{payment.verifiedByDaisy ? 'Verified' : 'Pending'}</span></td><td><button className="icon-button" onClick={() => openProperty(property)} aria-label={`Edit ${property.name} payments`}><ChevronRight size={17} /></button></td></tr>)}</tbody></table></div> : <>
                <div className="table-scroll property-table-wrap"><table className={showLandlord?'property-table with-landlord':'property-table'}><colgroup><col className="property-column"/><col className="amount-column"/><col className="amount-column"/><col className="amount-column"/>{showLandlord&&<col className="landlord-column"/>}<col className="bank-column"/><col className="status-column"/><col className="action-column"/></colgroup><thead><tr><th>Property</th><th className="number">Expected</th><th className="number">Collected</th><th className="number">Outstanding</th>{showLandlord&&<th className="number landlord-amount" title="Landlord total including Airbnb excess already returned by Castle">Pay To Landlord</th>}<th>Bank Details</th><th>Status</th><th><span className="sr-only">Open property</span></th></tr></thead><tbody>{filtered.map((property, index) => <tr key={property.id}><td><button className="property-name-cell" title={property.name} onClick={() => openProperty(property)}><span className={`property-icon tint-${index % 3}`}><Building2 size={21} strokeWidth={1.6} /></span><span><strong>{property.name}</strong><small>{property.manager || 'No manager assigned'}</small></span></button></td><td className="number">{money(property.totalCents)}</td><td className="number collected-cell">{money(collected(property))}</td><td className="number balance-cell">{money(balance(property))}</td>{showLandlord&&<td className="number landlord-amount"><LandlordPayout property={property}/></td>}<td className="bank-details-cell" title={propertyBanks(property).join(', ') || 'Not Specified'}>{propertyBanks(property).join(', ') || 'Not Specified'}</td><td className="payment-status"><PaymentStatus property={property} /></td><td><button className="icon-button row-open" onClick={() => openProperty(property)} aria-label={`Open ${property.name}`}><ChevronRight size={17} /></button></td></tr>)}</tbody><tfoot><tr><td>Portfolio Total</td><td className="number">{money(visibleTotals.total)}</td><td className="number collected-cell">{money(visibleTotals.received)}</td><td className="number balance-cell">{money(visibleTotals.outstanding)}</td>{showLandlord&&<td className="number landlord-amount">{money(visibleTotals.payToLandlord||null)}</td>}<td /><td className="payment-status">{visibleTotals.excess>0 && <><small>Overpaid</small><strong className="credit-value">{money(visibleTotals.excess)}</strong></>}</td><td /></tr></tfoot></table></div>
                <div className="property-mobile-list">{filtered.map((property, index) => <button className="property-mobile-card" key={property.id} onClick={() => openProperty(property)}><div className="mobile-property-heading"><span className={`property-icon tint-${index % 3}`}><Building2 size={20} /></span><span><strong>{property.name}</strong><small>{property.manager || 'No manager assigned'}</small></span><ChevronRight size={18} /></div><div className="mobile-property-amounts"><span><small>Expected</small><strong>{money(property.totalCents)}</strong></span><span><small>Collected</small><strong className="collected-cell">{money(collected(property))}</strong></span><span><small>Outstanding</small><strong>{money(balance(property))}</strong></span></div>{showLandlord&&<LandlordPayout property={property} mobile/>}<p className="mobile-bank-details"><strong>Bank Details</strong> {propertyBanks(property).join(', ') || 'Not Specified'}</p><span className="mobile-status"><PaymentStatus property={property} /></span></button>)}</div>
              </>}
              <div className="table-footer"><span>Showing {view === 'properties' ? followUpProperties.length : filtered.length} of {propertyCount} properties</span><button onClick={()=>{pauseRefresh();setBankReportOpen(true);}}><ArrowDownToLine size={15}/>Bank Report</button><button onClick={() => void download()} disabled={exporting}><ArrowDownToLine size={15} />{exporting ? 'Exporting…' : "Export Workbook"}</button></div>
            </section>
            {view === 'overview' && <aside className="summary-column">
              <section className="panel collection-panel"><div className="section-title"><h2>Collection Progress</h2><span className="subtle-icon"><Wallet size={17} /></span></div><div className={Number.isInteger(progress) ? "progress-donut" : "progress-donut precise"} style={{ background: `conic-gradient(var(--green) 0% ${progress}%, #e5e7eb ${progress}% 100%)` }} role="img" aria-label={`${progress}% of expected amount collected`}><div><strong>{progress}<span>%</span></strong><small>collected</small></div></div><div className="progress-legend"><div><span><i className="legend-dot green" />Applied To Charges</span><strong>{money(covered)}</strong></div>{airbnbReturned>0&&<div><span><i className="legend-dot returned"/>Returned To Landlords</span><strong>{money(airbnbReturned)}</strong></div>}<div><span><i className="legend-dot gray" />Outstanding</span><strong>{money(outstanding)}</strong></div></div><div className="collection-note"><span className="note-icon"><ArrowUpRight size={16} /></span><p>{!total ? 'No charges this month.' : !outstanding ? 'Your expected amount is fully collected.' : <><strong>{money(outstanding)}</strong> left to collect this month.</>}</p></div></section>
              <section className="panel channel-panel"><h2>Payment Sources</h2><p>Collected by channel</p><div className="channel-stack">{channelTotals.map(channel => <div className="channel-row" key={channel.type}><span className={`channel-icon ${channel.type.toLowerCase()}`}>{channel.type === 'Airbnb' ? 'A' : channel.type === 'Vrbo' ? 'V' : <Building2 size={16} />}</span><div><span>{channel.type}</span><div className="channel-bar"><span style={{ width: `${received > 0 ? Math.max(0, channel.cents / received * 100) : 0}%` }} /></div></div><strong>{money(channel.cents)}</strong></div>)}</div></section>
            </aside>}
          </div>
          {view === 'overview' && <section className="review-callout"><span className="review-icon"><ClipboardCheck size={24} /></span><div><h3>{unverified ? 'A little review goes a long way.' : 'Keep every payment accounted for.'}</h3><p>{unverified ? `${unverified} payments are waiting for Daisy’s verification. Review payout and bank details to close the loop.` : 'Use reconciliation to match payout bundles to bank deposits and verify your records.'}</p></div><button className="button secondary" onClick={() => { setView('reconciliation'); setStatus('unverified'); }}>Review Payments<ArrowRight size={16} /></button></section>}
          <footer className="page-footer"><span><span className={`footer-dot ${configured ? 'live' : ''}`} />{configured ? 'Shared Google Sheets records' : 'Temporary preview · changes reset on reload'}</span><span>{snapshot.updatedAt ? `Records updated ${new Date(snapshot.updatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'Ready to review'}{snapshot.spreadsheetUrl && <a href={snapshot.spreadsheetUrl} target="_blank" rel="noreferrer">Open Spreadsheet<ExternalLink size={12} /></a>}</span></footer>
        </>}</RetainedWorkspace>
      </main>
      {snapshot && <CastleAssistant snapshot={snapshot} monthId={monthId} ask={configured?api.assistant:undefined} onApply={saveChanges} onImport={(kind,file,targetMonth)=>{const target=snapshot.months.find(m=>m.id===targetMonth);if(!target)return;setMonthId(targetMonth);if(kind==='bank')openBankImport(target,file);else openImport(target,file);}}/>}
    </div>
    <Presence present={!!notice}>{exiting => <div className="toast" role="status" data-exiting={exiting} inert={exiting}><CheckCircle2 size={18} />{notice}<button className="icon-button" aria-label="Dismiss notification" onClick={() => setNotice('')}><X size={16} /></button></div>}</Presence>
    <Presence present={!!selected}>{selected && <PropertyDrawer landlordSupported={landlordSupported} managers={managerRecords} editingSupported={snapshot?.recordEditingSchema===1} key={selected.id} property={selected} monthLabel={selectedMonth?.label ?? ''} configured={configured} onClose={() => setSelected(null)} onSave={async changes => { await saveChanges(selectedRevision,changes); setSelected(null); }} />}</Presence>
    <Presence present={adding && !!addingMonth}>{adding && addingMonth && <AddProperty landlordSupported={landlordSupported} propertyCatalog={snapshot?listingSuggestions(snapshot):[]} managers={managerRecords} onManageManagers={()=>{setAdding(false);navigate('managers');}} month={addingMonth} onClose={() => setAdding(false)} onSave={async changes => { await saveChanges(addingRevision,changes); setAdding(false); }} />}</Presence>
    <Presence present={bankImportOpen && !!bankMonth}>{bankImportOpen && bankMonth && <BankStatementImport ask={configured?api.assistant:undefined} snapshot={snapshot??undefined} initialFile={bankFile} initialOwnerTransfer={bankOwnerTransfer} month={bankMonth} supported={snapshot?.bankReceiptSchema===1} onClose={()=>setBankImportOpen(false)} onApply={async (changes,prepare)=>{await saveChanges(snapshot!.revision,changes,prepare);setBankImportOpen(false);}}/>}</Presence>
    <Presence present={importOpen && !!importMonth}>{importOpen && importMonth && <ImportWizard airbnbRecipientSupported={snapshot?.airbnbRecipientSchema===1} initialFile={spreadsheetFile} initialListing={importListing} managers={managerRecords} onManageManagers={()=>{setImportOpen(false);navigate('managers');}} month={importMonth} propertyCatalog={snapshot?listingSuggestions(snapshot):[]} onClose={() => setImportOpen(false)} onApply={async (changes,prepare) => { await saveChanges(snapshot!.revision,changes,prepare); setImportOpen(false); }} />}</Presence>
    <Presence present={bankReportOpen}>{bankReportOpen&&snapshot&&month&&<BankReport snapshot={snapshot} monthId={month.id} onClose={()=>setBankReportOpen(false)}/>}</Presence>
    <Presence present={helpOpen}>{helpOpen && <Dialog icon={BookOpen} title="Your Monthly AR Workflow" className="workflow-dialog" onClose={() => setHelpOpen(false)}><WorkflowGuide /></Dialog>}</Presence>
    <Presence present={settingsOpen}>{settingsOpen && <Dialog icon={Settings2} title="User Settings" className="settings-dialog" onClose={() => setSettingsOpen(false)}><UserSettings preferences={preferences} managers={allManagers} onSave={updatePreferences} onCancel={() => setSettingsOpen(false)} /></Dialog>}</Presence>
  </div>;
}

function Metric({ title, value, detail, icon, tone = 'neutral', adornment }: { title: string; value: string; detail: string; icon: ReactNode; tone?: string; adornment?: ReactNode }) {
  return <article className={`metric-card ${tone}`}><div className="metric-header"><span>{title}</span><span className="metric-icon">{icon}</span></div><div className="metric-value">{value}{adornment}</div><div className="metric-detail">{detail}</div></article>;
}
function SystemBadge({ payment }: { payment: Payment }) { const status = systemStatus(payment); return <span className={`system-badge ${status.toLowerCase()}`}>{status === 'Matched' ? <Check size={12} /> : status === 'Mismatch' ? <X size={12} /> : <Clock3 size={12} />}{status}</span>; }

export function Dialog({ icon: Icon=HousePlus, title, onClose, children, className = '', busy = false, subtitle }: { icon?: LucideIcon; title: string; onClose: () => void; children: ReactNode; className?: string; busy?: boolean; subtitle?: string }) {
  const exiting = useExiting();
  const background=useBackgroundForm(title,busy);
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    if (!exiting || background.minimized) return;
    // Inert contents can release focus to the page. Keep keyboard actions
    // blocked, like backdrop clicks, until the closing dialog is removed.
    function blockKeys(event: KeyboardEvent) { event.preventDefault(); event.stopImmediatePropagation(); }
    document.addEventListener('keydown', blockKeys, true);
    return () => document.removeEventListener('keydown', blockKeys, true);
  }, [exiting,background.minimized]);
  useEffect(() => {
    if(background.minimized)return;
    const prior = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    ref.current?.focus();
    return () => { document.body.style.overflow = overflow; prior?.focus(); };
  }, [background.minimized]);
  function onKeyDown(event: React.KeyboardEvent) {
    if (exiting) { event.preventDefault(); event.stopPropagation(); return; }
    // Let an open native picker handle Escape before dismissing its dialog.
    const target = event.target instanceof Element ? event.target.closest('select') : null;
    if (event.key === 'Escape' && CSS.supports('selector(select:open)') && target?.matches(':open')) {
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && !busy) { event.stopPropagation(); close.current(); }
    if (event.key !== 'Tab') return;
    const focusable = ref.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]');
    if (!focusable?.length) { event.preventDefault(); return; }
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (document.activeElement === last || document.activeElement === ref.current)) { event.preventDefault(); first.focus(); }
  }
  return <div style={background.minimized?{display:'none'}:undefined} className={`modal-backdrop ${className === 'drawer' ? 'drawer-backdrop' : ''}`} data-exiting={exiting} onMouseDown={event => { if (event.target === event.currentTarget && !busy && !exiting) onClose(); }}><div className={`dialog ${className}`} ref={ref} inert={exiting} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={subtitle ? titleId+'-context' : undefined} onKeyDown={onKeyDown}>
    <div className="dialog-header">
      <div className="dialog-symbol" aria-hidden="true"><Icon size={22}/></div>
      <div className="dialog-heading"><h2 id={titleId}>{title}</h2>{subtitle && <p id={titleId+'-context'}>{subtitle}</p>}</div>
      <FormWindowControls onMinimize={busy?background.minimize:undefined} onClose={onClose} closeDisabled={busy||exiting}/>
    </div>
    {children}
  </div></div>;
}

export function PropertyDrawer({ landlordSupported, property, monthLabel, configured, managers, editingSupported, onClose, onSave }: { landlordSupported:boolean; managers:AccountManager[]; editingSupported:boolean; property: Property; monthLabel: string; configured: boolean; onClose: () => void; onSave: (changes: Change[]) => Promise<void> }) {
  const askConfirmation=useConfirmation();
  const [name,setName]=useState(property.name),[assignedManager,setAssignedManager]=useState(property.manager);
  const [total, setTotal] = useState(formatAmount(property.totalCents));
  const initialLandlord = formatAmount(property.payToLandlordCents??null);
  const [landlord, setLandlord] = useState(initialLandlord);
  const initialDrafts = useMemo(() => Object.fromEntries(property.payments.map(payment => [payment.id, { type:payment.type, bankDetails:payment.bankDetails??'', amount: formatAmount(payment.amountCents), payoutDate: payment.payoutDate, bundle: formatAmount(payment.bundleCents), bankDate: payment.bankDate, bank: formatAmount(payment.bankCents), verifiedByDaisy: payment.verifiedByDaisy }])), [property]);
  const [drafts, setDrafts] = useState<Record<string, PaymentDraft>>(initialDrafts);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = landlord !== initialLandlord || name !== property.name || assignedManager !== property.manager || total !== formatAmount(property.totalCents) || JSON.stringify(drafts) !== JSON.stringify(initialDrafts);
  const previewPayments = property.payments.map(payment => {
    const draft = drafts[payment.id];
    let amountCents = payment.amountCents;
    try { amountCents = parseMoney(draft.amount); } catch { /* Save validates incomplete amounts. */ }
    return {...payment, type: draft.type ?? payment.type, amountCents};
  });
  let previewTotal = property.totalCents;
  try { previewTotal = parseMoney(total) ?? 0; } catch { /* Keep last valid total in summary while editing. */ }
  const {received:previewCollected, difference, airbnbReturned, retained} =
    propertyAmounts({...property, totalCents:previewTotal, payments:previewPayments});
  function update(id: string, field: keyof PaymentDraft, value: string | boolean) { setDrafts(current => ({ ...current, [id]: { ...current[id], [field]: value } })); }
  async function close() { if (!dirty || await askConfirmation({title:'Discard Unsaved Changes?',message:'Your changes to this property have not been saved.',confirmLabel:'Discard Changes',destructive:true})) onClose(); }
  async function save(event: FormEvent) {
    event.preventDefault(); setError('');
    try {
      const amount = parseMoney(total);
      if (amount === null || amount < 0) throw new Error('Enter an expected amount of zero or more.');
      const changes: Change[] = [];
      if(!name.trim())throw new Error('Enter a property name.');
      if(name.trim()!==property.name||assignedManager!==property.manager)changes.push({kind:'updateProperty',propertyId:property.id,name:name.trim(),manager:assignedManager});
      if (amount !== property.totalCents) changes.push({ kind: 'setTotal', propertyId: property.id, amountCents: amount });
      if(landlordSupported&&!property.bundleOnly){
        const cents=parseLandlordAmount(landlord);
        if(cents!==(property.payToLandlordCents??0))changes.push({kind:'setPayToLandlord',propertyId:property.id,amountCents:cents});
      }
      for (const payment of property.payments) {
        const fields = paymentDraftToFields(payment, drafts[payment.id]);
        if (Object.keys(fields).length) changes.push({ kind: 'updatePayment', paymentId: payment.id, fields });
      }
      if (!changes.length) { onClose(); return; }
      setSaving(true); await onSave(changes);
    } catch (e) { setError(errorText(e)); } finally { setSaving(false); }
  }
  async function remove(payment?:Payment){
    const description=payment ? 'this '+payment.type+' payment row' : '"'+property.name+'" and all '+property.payments.length+' payment rows in '+monthLabel;
    if(!await askConfirmation({title:payment?'Delete Payment?':'Delete Property?',message:'Delete '+description+'? This removes the record from '+(configured?'Google Sheets':'the local preview')+'.'+(dirty?' Unsaved edits will be discarded.':''),confirmLabel:payment?'Delete Payment':'Delete Property',destructive:true}))return;
    setSaving(true);setError('');try{await onSave([payment?{kind:'deletePayment',paymentId:payment.id}:{kind:'deleteProperty',propertyId:property.id}]);}catch(e){setError(errorText(e));}finally{setSaving(false);}
  }
  return <Dialog icon={Building} title={property.name} subtitle={`${property.manager || 'No manager'} · ${monthLabel}`} className="drawer" onClose={close} busy={saving}><form className="drawer-form" onSubmit={save}><div className="drawer-content">{!editingSupported&&<p className="field-help">Update the Apps Script deployment to enable property editing and record deletion.</p>}<div className="record-property-fields"><label>Property Name<input aria-label="Property name" value={name} onChange={e=>setName(e.target.value)} maxLength={160} disabled={saving||!editingSupported} required/></label><label>Account Manager<ManagerSelect managers={managers} value={assignedManager} currentValue={property.manager} onChange={setAssignedManager} disabled={saving||!editingSupported}/></label></div>{property.bundleOnly?<div className="drawer-summary"><div><span>Report type</span><strong>Bundle matching only</strong></div><div><span>Airbnb payments</span><strong>{money(previewCollected)}</strong></div></div>:<div className="drawer-summary"><label>Expected Amount<input aria-label="Property expected amount" inputMode="decimal" value={total} onChange={event => setTotal(event.target.value)} required disabled={saving} /></label><div><span>Collected</span><strong className="collected-cell">{money(previewCollected)}</strong></div><div><span>Outstanding</span><strong>{money(Math.max(0, difference))}</strong></div>
    {airbnbReturned > 0 && <div className="drawer-return" aria-live="polite">
      <div><span>Returned To Landlord</span><strong>{money(airbnbReturned)}</strong></div>
      <div><span>Kept By Castle</span><strong>{money(retained)}</strong></div>
    </div>}
    {difference < 0 && <div className="drawer-credit"><span>Overpaid</span><strong className="credit-value">{money(-difference)}</strong></div>}
    {landlordSupported&&<LandlordAmountField value={landlord} onChange={setLandlord} disabled={saving} returned={airbnbReturned}/>}
  </div>}<div className="drawer-section-heading"><h3>Payment Details</h3><span>{property.payments.length} payment rows</span></div><p className="field-help">Leave an amount blank to clear it. Enter 0 to record a zero payment.</p><div className="payment-cards">{property.payments.map((payment, index) => {
    const draft = drafts[payment.id];
    let preview = payment;
    try { preview = { ...payment, ...paymentDraftToFields(payment,draft) }; if(Object.keys(paymentDraftToFields(payment,draft)).some(key=>key!=='verifiedByDaisy'))preview.verifiedBySystem=false; } catch { /* Invalid input is explained when saving. */ }
    return <fieldset className="payment-card" key={payment.id} disabled={saving}><legend><span className={`channel-icon ${payment.type.toLowerCase()}`}>{payment.type === 'Airbnb' ? 'A' : payment.type === 'Vrbo' ? 'V' : <Building2 size={14} />}</span>{payment.type}{payment.type === 'Airbnb' && <span className="payment-sequence">Payment {index + 1}</span>}</legend><div className="payment-field-grid"><label>Payment Type<select aria-label={`Payment ${index+1} type`} value={draft.type} onChange={e=>update(payment.id,'type',e.target.value)} disabled={!editingSupported||property.bundleOnly||payment.receivedBy==='owner'}><option>Airbnb</option><option>Vrbo</option><option>Owner</option></select></label>{payment.type==='Airbnb'&&<div className="system-field"><span>Payment Recipient</span><strong>{payment.receivedBy==='owner'?'Received By Owner':'Received By Castle'}</strong></div>}<label>Payment Amount<input aria-label={`${payment.type} ${index + 1} payment amount`} inputMode="decimal" placeholder="0.00" value={draft.amount} onChange={event => update(payment.id, 'amount', event.target.value)} /></label><label>Payout Date<input type="date" value={draft.payoutDate} onChange={event => update(payment.id, 'payoutDate', event.target.value)} /></label><label>Bundle Amount{draft.type==='Owner'&&draft.bundle&&' (Reference)'}<input inputMode="decimal" placeholder="Not entered" value={draft.bundle} onChange={event => update(payment.id, 'bundle', event.target.value)} /></label><label>Bank Details<input type="text" aria-label={`Payment ${index+1} bank details`} value={draft.bankDetails??''} placeholder="e.g. Checking 5864" onChange={e=>update(payment.id,'bankDetails',e.target.value)}/></label><label>Bank Amount<input inputMode="decimal" placeholder="Not entered" value={draft.bank} onChange={event => update(payment.id, 'bank', event.target.value)} /></label><label>Bank Date<input type="date" value={draft.bankDate} onChange={event => update(payment.id, 'bankDate', event.target.value)} /></label><div className="system-field"><span>System Verification</span><SystemBadge payment={preview} /></div></div><div className="payment-card-footer"><label className="verification-checkbox"><input type="checkbox" checked={draft.verifiedByDaisy} onChange={event => update(payment.id, 'verifiedByDaisy', event.target.checked)} /><span>Verified by Daisy</span><ShieldCheck size={15} /></label><button type="button" className="button danger compact payment-delete" onClick={()=>void remove(payment)} disabled={saving||!editingSupported}><Trash2 size={15}/>Delete Payment</button></div></fieldset>;
  })}</div><div className="drawer-info"><ShieldCheck size={18} /><p>System verification reflects bank matching. Editing payment evidence clears prior verification. Daisy’s verification records a separate manual review.</p></div></div><div className="drawer-footer">{error && <div className="form-error" role="alert">{error}</div>}<div className="drawer-footer-actions"><button type="button" className="button danger compact" onClick={()=>void remove()} disabled={saving||!editingSupported}><Trash2 size={15}/>Delete Property</button><span>{configured ? 'Saved to your shared Google Sheet' : 'Temporary preview · resets on reload'}</span><button type="button" className="button secondary" onClick={close} disabled={saving}>Cancel</button><button type="submit" className="button primary" disabled={saving || !dirty}>{saving ? <Loader2 size={16} className="spin" /> : <Check size={16} />}{saving ? 'Saving…' : "Save Changes"}</button></div></div></form></Dialog>;
}

export function AddProperty({ landlordSupported=false, propertyCatalog, month, managers, onManageManagers, onClose, onSave }: { landlordSupported?:boolean; propertyCatalog:{name:string;manager:string}[]; managers: AccountManager[]; onManageManagers:()=>void; month: Month; onClose: () => void; onSave: (changes: Change[]) => Promise<void> }) {
  const askConfirmation=useConfirmation();
  const [landlord, setLandlord] = useState('');
  const [name, setName] = useState(''); const [manager, setManager] = useState(''); const [amount, setAmount] = useState(''); const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault(); setError('');
    try {
      if (!name.trim()) throw new Error('Enter a property name.');
      if (!managers.some(m=>m.active&&m.name===manager)) throw new Error('Choose a registered account manager.');
      if (month.properties.some(property => !property.bundleOnly && property.name.trim().toLowerCase() === name.trim().toLowerCase())) throw new Error('This property already exists in the selected month.');
      const total = parseMoney(amount); if (total === null || total < 0) throw new Error('Enter an outstanding balance of zero or more.');
      const payToLandlordCents=landlordSupported?parseLandlordAmount(landlord):0;
      setSaving(true); await onSave([{ kind: 'addProperty', monthId: month.id, name: name.trim(), manager: manager.trim(), totalCents: total, ...(payToLandlordCents?{payToLandlordCents}:{}) }]);
    } catch (e) { setError(errorText(e)); } finally { setSaving(false); }
  }
  return <Dialog className="add-property-dialog" title="Add Property" subtitle={`Create a record for ${month.label}`} onClose={onClose} busy={saving}><form onSubmit={submit} className="add-form"><label>Property Name<input value={name} list="existing-property-names" onChange={event => {const value=event.target.value;setName(value);const key=(name:string)=>name.trim().replace(/\s+/g,' ').toLowerCase();const previous=propertyCatalog.find(p=>key(p.name)===key(name));const existing=propertyCatalog.find(p=>key(p.name)===key(value));if(existing)setManager(existing.manager);else if(previous)setManager('');}} placeholder="e.g. Castle Beach House" maxLength={120} required disabled={saving} /></label><label>Account Manager<datalist id="existing-property-names">{propertyCatalog.map(p=><option key={p.name} value={p.name}/>)}</datalist><ManagerSelect managers={managers} required value={manager} onChange={setManager} disabled={saving}/><small>You can change the saved manager for this month.</small></label><button type="button" className="button quiet compact" disabled={saving} onClick={async()=>{if(!(name||amount||manager||landlord)||await askConfirmation({title:'Leave This Form?',message:'Opening Account Managers will discard this unsaved property form.',confirmLabel:'Discard And Continue',destructive:true}))onManageManagers();}}>Manage Account Managers</button><label>Outstanding Balance<input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00" required disabled={saving} /></label><p className="field-help">Enter the amount owed to Castle. Airbnb payouts sent directly to the owner won’t reduce this balance.</p>{landlordSupported&&<LandlordAmountField value={landlord} onChange={setLandlord} disabled={saving}/>}{error && <div className="form-error" role="alert">{error}</div>}<div className="form-actions"><button type="button" className="button secondary" onClick={onClose} disabled={saving}>Cancel</button><button type="submit" className="button primary" disabled={saving}>{saving ? <Loader2 size={16} className="spin" /> : <Plus size={16} />}{saving ? 'Adding…' : "Add Property"}</button></div></form></Dialog>;
}
