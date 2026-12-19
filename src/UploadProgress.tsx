import {useEffect, useId, useState, useSyncExternalStore, type CSSProperties} from 'react';
import {createPortal} from 'react-dom';
import {ArrowUpRight, CircleAlert, CircleCheck, Clock3, CloudUpload, FileUp, GitCompare, X} from 'lucide-react';
import {dismissProgress, getProgress, progressPercent, subscribeProgress, type OperationProgress} from './operation-progress';
import {getBackgroundPanels, subscribeBackgroundPanels, type BackgroundPanel} from './background-panels';
import {Presence} from './Presence';
import './upload-progress.css';

function ElapsedTime({startedAt}:{startedAt:number}) {
  const seconds = () => Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const [elapsed, setElapsed] = useState(seconds);
  useEffect(() => {
    const timer = window.setInterval(() => setElapsed(seconds()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const twoDigits = (n:number) => String(n).padStart(2, '0');
  return <span className="progress-elapsed" aria-hidden="true" title="Elapsed Time">
    <Clock3 size={13}/>{twoDigits(Math.floor(elapsed / 60))}:{twoDigits(elapsed % 60)}
  </span>;
}

function notificationCopy(operation:OperationProgress) {
  const {kind, state, title, label, review} = operation;
  if (review) return {title:'Review Required', label};
  if (state === 'complete' && kind === 'save') {
    return {title:'Records Saved', label:'Your changes are saved in Google Sheets.'};
  }
  if (state === 'complete' && kind === 'preview') {
    return {title:'Preview Updated', label:'Changes reset when you reload this page.'};
  }
  // A missing response can mean a successful write. Keep the original recovery instructions.
  if (state === 'error' && kind !== 'file') return {title:'Save Needs Attention', label};
  return {title, label};
}

// Two identical periods let each wave drift by one full period without a seam.
const wave = 'M0 0 C16 -10 34 -10 50 0 S84 10 100 0 S134 -10 150 0 S184 10 200 0 V120 H0 Z';

function LiquidProgress({label, percent, count, file}:{
  label:string; percent?:number; count?:string; file:boolean;
}) {
  const id = useId();
  const Icon = file ? FileUp : CloudUpload;
  const style = percent === undefined ? undefined : {'--waterline': `${100-percent}%`} as CSSProperties;
  return <span className="progress-liquid" role="progressbar" aria-label={label}
    aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-valuetext={count} style={style}>
    <svg viewBox="0 0 100 100" className="liquid-glass" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-water`} x1="0" y1="0" x2=".35" y2="1">
          <stop stopColor="#19b989"/><stop offset="1" stopColor="#096044"/>
        </linearGradient>
        <clipPath id={id}><path className="liquid-surface" d={wave}/></clipPath>
      </defs>
      <path className="liquid-surface liquid-far" d={wave} fill="#8bdfc5"/>
      <Icon x={24} y={24} size={52} strokeWidth={2}/>
      {/* The submerged part of the icon stays legible as the waterline moves. */}
      <g clipPath={`url(#${id})`}>
        <rect width="100" height="100" fill={`url(#${id}-water)`}/>
        <circle className="liquid-bubble" cx="19" cy="86" r="3"/>
        <circle className="liquid-bubble" cx="81" cy="92" r="4"/>
        <circle className="liquid-bubble" cx="72" cy="97" r="2"/>
        <Icon x={24} y={24} size={52} strokeWidth={2} color="white"/>
      </g>
    </svg>
  </span>;
}

export function ProgressNotification({operation}:{operation:OperationProgress}) {
  const {state, kind, review} = operation;
  const {title, label} = notificationCopy(operation);
  const active = state === 'working' && !review;
  const percent = active ? progressPercent(operation) : undefined;
  const count = percent === undefined ? undefined :
    `${operation.completed!.toLocaleString()} of ${operation.total!.toLocaleString()} ${operation.unit ?? 'steps'}`;
  const Icon = review ? GitCompare : state === 'error' ? CircleAlert : CircleCheck;
  return <section className="upload-progress-item" data-state={review ? 'review' : state}>
    {active
      ? <LiquidProgress label={`${title} · ${label}`} percent={percent} count={count} file={kind==='file'}/>
      : <span className="progress-symbol" aria-hidden="true"><Icon size={23} strokeWidth={1.9}/></span>}
    <div className="progress-copy" role={state === 'error' || review ? 'alert' : 'status'} aria-atomic="true">
      <strong>{title}</strong>
      <p>{label}</p>
      {count && <small className="progress-count" aria-hidden="true">{count}</small>}
    </div>
    <div className="progress-meta">
      {active && (percent === undefined
        ? <ElapsedTime startedAt={operation.startedAt}/>
        : <span className="progress-percent">{percent}%</span>)}
      {state !== 'working' && <button className="progress-dismiss" type="button" aria-label={`Dismiss ${title}`}
        onClick={() => dismissProgress(operation.id)}><X size={17}/></button>}
    </div>
    {active && <svg className="liquid-ripples" aria-hidden="true" viewBox="0 -10 100 26" preserveAspectRatio="none">
      <path d={wave} fill="#e1f6ee"/>
      <path d={wave} fill="#bce9d8"/>
    </svg>}
    {review && <button type="button" className="progress-review" onClick={review}>
      Review Changes <ArrowUpRight size={15} aria-hidden="true"/>
    </button>}
  </section>;
}

export default function UploadProgress() {
  const operations = useSyncExternalStore(subscribeProgress, getProgress);
  const panels = useSyncExternalStore(subscribeBackgroundPanels, getBackgroundPanels);
  const needsTab = operations.some(p => p.state === 'working') || panels.length > 0;
  useEffect(() => {
    if (!needsTab) return;
    const protect = (event:BeforeUnloadEvent) => {event.preventDefault(); event.returnValue = '';};
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [needsTab]);

  const [host, setHost] = useState<Element>(document.body);
  useEffect(() => {
    // Native modals make the underlying document inert. Keep their actions reachable.
    const sync = () => setHost(Array.from(document.querySelectorAll('dialog:modal')).at(-1) ?? document.body);
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {childList:true, subtree:true, attributes:true, attributeFilter:['open']});
    sync();
    return () => observer.disconnect();
  }, []);

  const drafts = panels.filter(panel => !panel.busy);
  return createPortal(<ProgressPanel operations={operations} drafts={drafts}/>, host);
}

export function ProgressPanel({operations, drafts}:{operations:OperationProgress[]; drafts:BackgroundPanel[]}) {
  return <Presence present={operations.length + drafts.length > 0}>{exiting =>
    <aside className="upload-progress-panel" aria-label="File And Save Progress" data-exiting={exiting} inert={exiting}>
      {operations.map(operation => <ProgressNotification key={operation.id} operation={operation}/>)}
      {drafts.length > 0 && <h3 className="progress-drafts">Minimized Windows <span>{drafts.length}</span></h3>}
      {drafts.map(panel => <button className="progress-resume" type="button" key={panel.id} onClick={panel.open}>
        <span>Resume {panel.title}</span><ArrowUpRight size={16} aria-hidden="true"/>
      </button>)}
    </aside>}
  </Presence>;
}
