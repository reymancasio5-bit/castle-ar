import {useEffect, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {ArrowUpRight, CircleAlert, CircleCheck, Clock3, CloudUpload, FileUp, GitCompare, X} from 'lucide-react';
import {dismissProgress, getProgress, progressPercent, subscribeProgress, type OperationProgress} from './operation-progress';
import {getBackgroundPanels, subscribeBackgroundPanels} from './background-panels';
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

export function ProgressNotification({operation}:{operation:OperationProgress}) {
  const {state, kind, review} = operation;
  const {title, label} = notificationCopy(operation);
  const active = state === 'working' && !review;
  const percent = active ? progressPercent(operation) : undefined;
  const Icon = review ? GitCompare : state === 'error' ? CircleAlert : state === 'complete' ? CircleCheck :
    kind === 'file' ? FileUp : CloudUpload;
  return <section className="upload-progress-item" data-state={review ? 'review' : state}>
    <span className="progress-symbol" aria-hidden="true"><Icon size={23} strokeWidth={1.9}/></span>
    <div className="progress-copy" role={state === 'error' || review ? 'alert' : 'status'} aria-atomic="true">
      <strong>{title}</strong>
      <p>{label}</p>
    </div>
    <div className="progress-meta">
      {active && (percent === undefined
        ? <ElapsedTime startedAt={operation.startedAt}/>
        : <span className="progress-percent">{percent}%</span>)}
      {state !== 'working' && <button className="progress-dismiss" type="button" aria-label={`Dismiss ${title}`}
        onClick={() => dismissProgress(operation.id)}><X size={17}/></button>}
    </div>
    {active && <div className="progress-meter">
      <div className="progress-track" role="progressbar" aria-label={`${title} · ${label}`}
        aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <span className={percent === undefined ? 'progress-sweep' : 'progress-fill'}
          style={percent === undefined ? undefined : {width:`${percent}%`}}/>
      </div>
      {percent !== undefined && <small>
        {operation.completed!.toLocaleString()} of {operation.total!.toLocaleString()} {operation.unit ?? 'steps'}
      </small>}
    </div>}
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
  if (!operations.length && !drafts.length) return null;
  return createPortal(<aside className="upload-progress-panel" aria-label="File And Save Progress">
    {operations.map(operation => <ProgressNotification key={operation.id} operation={operation}/>)}
    {drafts.map(panel => <button className="progress-resume" type="button" key={panel.id} onClick={panel.open}>
      <span>Resume {panel.title}</span><ArrowUpRight size={16} aria-hidden="true"/>
    </button>)}
  </aside>, host);
}
