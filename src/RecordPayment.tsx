import {useState, type FormEvent} from 'react';
import {Check, ChevronDown, Loader2, ReceiptText} from 'lucide-react';
import {Dialog} from './App';
import {useConfirmation} from './Confirmation';
import {money, propertyAmounts} from './domain';
import {preparePayment, type ManualPayment} from './ledger';
import type {Change, Property} from './types';

type Props = {
  property: Property;
  monthLabel: string;
  configured: boolean;
  allowOwnerPayout: boolean;
  allowBankDetails: boolean;
  onSave: (changes: Change[]) => Promise<void>;
  onClose: () => void;
};

export default function RecordPayment({property, monthLabel, configured, allowOwnerPayout, allowBankDetails, onSave, onClose}: Props) {
  const confirm = useConfirmation();
  const [draft,setDraft] = useState<ManualPayment>({type:'',amount:'',payoutDate:'',bundle:'',bankDetails:'',directToOwner:false});
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState('');
  const current = propertyAmounts(property);
  const due = Math.max(current.difference,0);
  let prepared: ReturnType<typeof preparePayment> | undefined;
  let validation = '';
  try { prepared = preparePayment(property, draft); }
  catch (e) { validation = (e as Error).message; }
  const next = prepared?.preview;
  const newReturn = next ? next.airbnbReturned - current.airbnbReturned : 0;
  function update(patch: Partial<ManualPayment>) {
    setDraft({...draft, ...patch});
    setError('');
  }
  async function close() {
    if (!(draft.amount || draft.payoutDate || draft.bundle || draft.bankDetails) ||
        await confirm({title:'Discard Payment?',message:'This payment has not been saved.',confirmLabel:'Discard Payment',destructive:true})) onClose();
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (!prepared) {setError(validation); return;}
    if (prepared.possibleDuplicate && !await confirm({
      title:'Possible Duplicate Payment',
      message:`A ${draft.type} payment for this amount already appears under ${property.name} in ${monthLabel}. Save this as a separate payment?`,
      confirmLabel:'Add Separate Payment',
    })) return;
    setSaving(true);
    try { await onSave([prepared.change]); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save the payment.'); }
    finally {setSaving(false);}
  }

  return <Dialog icon={ReceiptText} title={property.name} subtitle={`Add Payment · ${monthLabel} · ${property.manager || 'No manager'}`}
    className="record-payment" busy={saving} onClose={close}>
    <form onSubmit={save}>
      <fieldset disabled={saving}>
        <div className="payment-totals">
          <span>Expected<strong>{money(property.totalCents)}</strong></span>
          <span>Collected<strong>{money(current.received)}</strong></span>
          <span>{current.difference < 0 ? 'Overpaid' : 'Outstanding'}<strong>{money(Math.abs(current.difference))}</strong></span>
        </div>
        <div className="payment-pick" role="group" aria-label="Payment Source">
          <strong>Payment Source</strong>
          <div>{(['Owner','Airbnb','Vrbo'] as const).map(type =>
            <button type="button" key={type} aria-pressed={draft.type===type}
              onClick={()=>update({type,directToOwner:type==='Airbnb' && draft.directToOwner})}>
              {draft.type===type && <Check size={15}/>}{type}
            </button>)}</div>
        </div>
        {draft.type==='Airbnb' && allowOwnerPayout && <label className="direct-option">
          <input type="checkbox" checked={draft.directToOwner} onChange={e=>update({directToOwner:e.target.checked})}/>
          Airbnb Paid The Owner Directly
        </label>}
        <div className="payment-entry-grid">
          <label>Payment Amount
            <input inputMode="decimal" value={draft.amount} onChange={e=>update({amount:e.target.value})} placeholder="0.00" required/>
          </label>
          <label>Payout Date <span>(Optional)</span>
            <input type="date" value={draft.payoutDate} onChange={e=>update({payoutDate:e.target.value})}/>
          </label>
        </div>
        {due>0 && !draft.directToOwner && <button type="button" className="use-balance" onClick={()=>update({amount:(due/100).toFixed(2)})}>Use Outstanding Amount · {money(due)}</button>}
        <details className="payment-extras">
          <summary><ChevronDown size={16}/>Bundle{allowBankDetails ? ' And Bank Details' : ' Details'} <span>(Optional)</span></summary>
          <div className="payment-entry-grid">
            <label>Full Bundle Amount<input inputMode="decimal" placeholder="0.00" value={draft.bundle} onChange={e=>update({bundle:e.target.value})}/></label>
            {allowBankDetails && <label>Bank Details<input value={draft.bankDetails} onChange={e=>update({bankDetails:e.target.value})} placeholder="e.g. Checking 5864"/></label>}
          </div>
          <p>Enter only this property’s share under Payment Amount.</p>
        </details>
        {(next || draft.directToOwner || draft.type==='Owner') && <div className="payment-projection" aria-live="polite">
          {next && <strong>{next.difference<0 ? 'Overpaid After Payment' : 'Outstanding After Payment'} <b>{money(Math.abs(next.difference))}</b></strong>}
          {newReturn>0 && <p>{money(newReturn)} recorded as returned to the landlord. No money will be sent.</p>}
          {draft.directToOwner && <p>Direct payouts leave Castle’s collections and balance unchanged.</p>}
          {draft.type==='Owner' && <p>Use Import Bank Statement to split or link a deposit.</p>}
          {prepared?.possibleDuplicate && <p className="entry-warning">Possible duplicate. Check existing payments.</p>}
        </div>}
        {error && <div role="alert" className="form-error">{error}</div>}
      </fieldset>
      <div className="form-actions">
        {!configured && <span>Temporary Preview</span>}
        <button type="button" className="button secondary" onClick={close} disabled={saving}>Cancel</button>
        <button type="submit" className="button primary" disabled={saving}>{saving ? <Loader2 size={16} className="spin"/> : <Check size={16}/>}{saving ? 'Saving…' : 'Save Payment'}</button>
      </div>
    </form>
  </Dialog>;
}
