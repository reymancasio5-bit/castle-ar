import { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CircleAlert, Undo2 } from 'lucide-react';
import type { RowChoices } from './amount-matching.ts';
import type { BulkImportPreview } from './bulk-import.ts';
import { normalizePropertyName } from './import.ts';
import { money } from './domain.ts';
import type { Month } from './types.ts';

type Props = {month:Month; preview:BulkImportPreview; choices:RowChoices; onChange:(choices:RowChoices)=>void};
const pageSize = 12;
const needsAttention = (row:BulkImportPreview['rows'][number]) => row.status==='invalid' || row.status==='unmatched';

export default function AmountMatches({month,preview,choices,onChange}:Props) {
  const [page,setPage] = useState(0);
  const [issuesOnly,setIssuesOnly] = useState(false);
  const [editing,setEditing] = useState<number>();
  const properties = useMemo(() => month.properties.filter(property=>!property.bundleOnly)
    .sort((a,b)=>a.name.localeCompare(b.name)),[month]);
  const issueCount = preview.invalidCount + preview.unmatchedCount;
  // Templates may have hundreds of unused names. Keep them in the audit review,
  // but show only filled or explicitly skipped rows while resolving matches.
  const visible = preview.rows.filter(row => issuesOnly ? needsAttention(row) :
    row.status!=='skipped' || !!row.originalAmount.trim() || choices[row.sourceRow]===null);
  const lastPage = Math.max(0,Math.ceil(visible.length/pageSize)-1);
  const active = Math.min(page,lastPage);
  const start = active*pageSize;
  const rows = visible.slice(start,start+pageSize);
  function choose(row:number, value:string|null) {
    const next = {...choices};
    if (value==='') delete next[row];
    else next[row]=value;
    onChange(next);
    setEditing(undefined);
  }
  return <section className="amount-matches" aria-labelledby="property-matches-title">
    <div className="import-section-heading">
      <h3 id="property-matches-title">Property Matches</h3>
      <button type="button" className="import-text-button" aria-pressed={issuesOnly} onClick={()=>{setIssuesOnly(!issuesOnly);setPage(0);}}>
        {issuesOnly?'Show All Amounts':`Needs Review (${issueCount})`}
      </button>
    </div>
    <p className="import-footnote">{preview.changes.length} {preview.changes.length===1?'property':'properties'} to update · {preview.skippedCount} skipped</p>
    <div className="amount-match-list">
      {rows.map(row=>{
        const index = row.sourceRow;
        const issue = needsAttention(row);
        const skipped = choices[index]===null;
        const changed = typeof choices[index]==='string';
        const editable = row.status!=='skipped' || changed;
        const showPicker = editing===index || row.status==='unmatched' || (issue && !row.propertyId);
        return <article key={index} className="amount-match-row" data-issue={issue} aria-label={`Source Row ${index}`}>
          <div>
            <small>Row {index}</small>
            <strong>{row.name||'No Name'}</strong>
          </div>
          <div className="amount-match-target">
            {showPicker && !skipped ? <select aria-label={`Property For Row ${index}`} value={choices[index]??''} onChange={event=>choose(index,event.target.value)}>
              <option value="">{changed?'Use Original Name':'Choose Property'}</option>
              {properties.map(property=><option key={property.id} value={property.name}>{property.name} · {property.manager}</option>)}
            </select> : editable ? <button type="button" className="import-text-button" onClick={()=>setEditing(index)} title="Change Property">
              {changed || normalizePropertyName(row.name)!==normalizePropertyName(row.propertyName??'') ? row.propertyName : 'Exact Match'}
            </button> : null}
            {issue ? <small className="amount-issue"><CircleAlert size={14}/>{row.reason}</small> :
              <small>{row.status==='ready' && <Check size={14}/>}{row.reason}</small>}
          </div>
          <div className="amount-match-value">
            <small>File Amount</small>
            <strong>{row.amountCents===undefined ? row.originalAmount || '—' : money(row.amountCents)}</strong>
          </div>
          <div>
            {skipped || changed ? <button className="import-text-button" type="button" aria-label={`Undo Row ${index}`} onClick={()=>choose(index,'')}><Undo2 size={14}/> Undo</button> : null}
            {editable && <button type="button" className="import-text-button" aria-label={`Skip Row ${index}`} onClick={()=>choose(index,null)}>Skip</button>}
          </div>
        </article>;
      })}
      {!rows.length && <p className="import-empty">{issuesOnly?'No flagged rows.':'No amounts found under this header.'}</p>}
    </div>
    {lastPage>0 && <div className="import-pagination"><span>{start+1}–{start+rows.length} of {visible.length}</span><div>
      <button type="button" className="import-icon-button" aria-label="Previous Matches" disabled={!active} onClick={()=>setPage(active-1)}><ArrowLeft size={16}/></button>
      <button type="button" className="import-icon-button" aria-label="Next Matches" disabled={active===lastPage} onClick={()=>setPage(active+1)}><ArrowRight size={16}/></button>
    </div></div>}
  </section>;
}
