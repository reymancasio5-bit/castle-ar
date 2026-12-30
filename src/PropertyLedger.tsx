import {Fragment, useRef, useState, type ReactNode} from 'react';
import {ArrowDown, ArrowUp, ArrowUpDown, Check, CheckCheck, ChevronLeft, ChevronRight, Clock3, ExternalLink, Pencil, Plus, X} from 'lucide-react';
import {balance, collected, money, overpaid, portfolioTotals, propertyAmounts, propertyStatus, systemStatus} from './domain';
import {propertyBanks} from './bank-details';
import {hasRecord, paymentLocation, propertyLink, sortedProperties, type Sort} from './ledger';
import type {Payment, Property} from './types';

type OpenRecord = (property: Property, paymentId?: string) => void;
type PaymentRow = {property: Property; payment: Payment; index: number};
type LedgerProps = {
  properties: Property[];
  owners: Map<string,string>;
  showLandlord: boolean;
  spreadsheetUrl?: string;
  shortDate: (date:string) => string;
  onOpen: OpenRecord;
  onPayment: (property:Property) => void;
};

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

function PaymentStatus({property}: {property: Property}) {
  const status = propertyStatus(property);
  const tone = status === 'Partially Paid' ? 'partial' : status.toLowerCase();
  return <>
    <span className={`status-badge ${tone}`}><span />{status}</span>
    {status === 'Overpaid' && <strong className="credit-value">{money(overpaid(property))}</strong>}
  </>;
}

export function SystemBadge({payment}: {payment: Payment}) {
  const status = systemStatus(payment);
  return <span className={`system-badge ${status.toLowerCase()}`}>
    {status === 'Matched' ? <Check size={13}/> : status === 'Mismatch' ? <X size={13}/> : <Clock3 size={13}/>}{status}
  </span>;
}

function Page<T>({items, children, label}: {items:T[]; children:(visible:T[])=>ReactNode; label:string}) {
  const [index,setIndex] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const size = 25;
  const pages = Math.ceil(items.length/size);
  const current = Math.min(index,Math.max(pages-1,0));
  const start = current*size;
  function go(page:number) {
    setIndex(page);
    top.current?.scrollIntoView({block:'start'});
  }
  return <div ref={top} className="ledger-page">
    {children(items.slice(start,start+size))}
    {pages>1 && <div className="ledger-pager">
      <span role="status">{start+1}–{Math.min(start+size,items.length)} of {items.length} {label}</span>
      <button className="button secondary compact" disabled={!current} onClick={()=>go(current-1)}><ChevronLeft size={15}/>Previous</button>
      <button className="button secondary compact" disabled={current===pages-1} onClick={()=>go(current+1)}>Next<ChevronRight size={15}/></button>
    </div>}
  </div>;
}

type RegisterProps = {rows: PaymentRow[]; shortDate: LedgerProps['shortDate']; onOpen: OpenRecord; embedded?:boolean};
export function PaymentRegister({rows,shortDate,onOpen,embedded=false}: RegisterProps) {
  return <Page items={rows} label="payments">{visible=>
    <div className="payment-register">
      <div className="register-line register-head" aria-hidden="true">
        <span>{embedded ? 'Source' : 'Property / Source'}</span><span>Payment</span><span>Full Bundle</span>
        <span>Bank Amount</span><span>Bank Details</span><span>System Check</span><span>Daisy Check</span><span/>
      </div>
      {visible.map(({property,payment,index})=>
        <button type="button" className="register-line register-item" key={payment.id} onClick={()=>onOpen(property,payment.id)}>
          <span className="register-name"><strong>{embedded ? payment.type : property.name}</strong>
            <small>{!embedded && payment.type+' · '}{paymentLocation(payment.id,index)}{payment.receivedBy==='owner' && ' · Paid To Owner'}</small>
          </span>
          <span data-label="Payment">{money(payment.amountCents)}<small>{payment.payoutDate && shortDate(payment.payoutDate)}</small></span>
          <span data-label="Full Bundle">{money(payment.bundleCents)}</span>
          <span data-label="Bank Amount">{money(payment.bankCents)}<small>{payment.bankDate && shortDate(payment.bankDate)}</small></span>
          <span data-label="Bank Details">{payment.bankDetails || '—'}</span>
          <span data-label="System Check"><SystemBadge payment={payment}/></span>
          <span data-label="Daisy Check"><span className={`verification-label ${payment.verifiedByDaisy?'verified':''}`}>
            {payment.verifiedByDaisy ? <CheckCheck size={14}/> : <Clock3 size={14}/>}{payment.verifiedByDaisy ? 'Verified' : 'Pending'}
          </span></span>
          <ChevronRight size={16} aria-hidden="true"/>
        </button>)}
    </div>}
  </Page>;
}

function Breakdown({property,owner,shortDate,onOpen,source}: {property:Property;owner?:string;source?:string;shortDate:LedgerProps['shortDate'];onOpen:OpenRecord}) {
  const amounts = propertyAmounts(property);
  const rows = property.payments.map((payment,index)=>({property,payment,index})).filter(({payment})=>hasRecord(payment));
  return <div className="ledger-detail">
    <div className="ledger-detail-heading">
      <strong>Payment Breakdown</strong>{owner && <span>Owner · {owner}</span>}
      {property.sourceArCents !== undefined && <span>Sheet AR <b>{money(property.sourceArCents)}</b></span>}
      {source && <a href={source} target="_blank" rel="noreferrer">View Source Rows <ExternalLink size={13}/></a>}
    </div>
    {rows.length ? <>
      <PaymentRegister rows={rows} onOpen={onOpen} shortDate={shortDate} embedded/>
      {rows.some(({payment})=>payment.bundleCents!==null && payment.bundleCents!==payment.amountCents) &&
        <p>Only this property’s share counts toward collections.</p>}
    </> : <p>No payments this month.</p>}
    {property.payments.some(p=>p.receivedBy==='owner') && <p>Direct owner payouts are excluded from collections.</p>}
    {amounts.airbnbReturned>0 && <p>Collected {money(amounts.received)} · Returned to landlord {money(amounts.airbnbReturned)} · Kept by Castle {money(amounts.retained)}</p>}
    {property.sourceArCents !== undefined && property.sourceArCents!==balance(property) &&
      <p className="ar-comparison">Sheet AR {money(property.sourceArCents)} differs from the outstanding balance of {money(balance(property))}. Check credits and Airbnb returns.</p>}
  </div>;
}

export default function PropertyLedger({properties,owners,showLandlord,shortDate,onOpen,onPayment,spreadsheetUrl}: LedgerProps) {
  const [sort,setSort] = useState<Sort>();
  const [expanded,setExpanded] = useState('');
  const totals = portfolioTotals(properties);
  const ordered = sortedProperties(properties,sort);
  const columns: Sort['column'][] = ['Property','Expected','Collected','Outstanding'];
  if(showLandlord) columns.push('Pay To Landlord');
  columns.push('Status');
  function orderBy(column: Sort['column']) {
    if (sort?.column!==column) setSort({column,ascending:column==='Property'||column==='Status'});
    else setSort({...sort,ascending:!sort.ascending});
  }
  function expand(property:Property){setExpanded(expanded===property.id?'':property.id);}
  function details(property:Property) {
    return <Breakdown property={property} owner={owners.get(property.id)} source={propertyLink(spreadsheetUrl,property)} shortDate={shortDate} onOpen={onOpen}/>;
  }
  function actions(property:Property, mobile=false) {
    return <div className="ledger-actions">
      <button className="add-receipt" aria-label={`Add payment for ${property.name}`} onClick={()=>onPayment(property)}><Plus size={15}/>Add Payment</button>
      <button className="edit-record" title="Edit Record" onClick={()=>onOpen(property)} aria-label={`${mobile?'Edit':'Open'} ${property.name}`}><Pencil size={15}/>{mobile && 'Edit Record'}</button>
    </div>;
  }
  return <Page items={ordered} key={sort?.column+String(sort?.ascending)} label="properties">{visible=><>
    <div className="ledger-scroll">
      <table className="ledger-table">
        <thead><tr>
          {columns.map(column=>{
            const sorted = sort?.column===column;
            const Icon = !sorted ? ArrowUpDown : sort.ascending ? ArrowUp : ArrowDown;
            return <th key={column} scope="col" aria-sort={sorted ? sort.ascending?'ascending':'descending' : 'none'}>
              <button onClick={()=>orderBy(column)}>{column}<Icon size={13} aria-hidden="true"/></button>
            </th>;
          })}
          <th scope="col">Actions</th>
        </tr></thead>
        <tbody>{visible.map(property=>{
          const open = expanded===property.id;
          const banks = propertyBanks(property);
          return <Fragment key={property.id}>
            <tr className={open?'expanded-row':''}>
              <td><button className="expand-property" aria-expanded={open} onClick={()=>expand(property)}>
                <ChevronRight size={16}/><span><strong>{property.name}</strong>
                  <small>{property.manager || 'Unassigned'}{banks.length ? ' · '+banks.join(', ') : ''}</small>
                </span>
              </button></td>
              <td>{money(property.totalCents)}</td>
              <td>{money(collected(property))}</td>
              <td className={balance(property)>0?'due-amount':'settled-amount'}>{money(balance(property))}</td>
              {showLandlord && <td><LandlordPayout property={property}/></td>}
              <td className="payment-status"><PaymentStatus property={property}/></td>
              <td>{actions(property)}</td>
            </tr>
            {open && <tr className="detail-row"><td colSpan={columns.length+1}>{details(property)}</td></tr>}
          </Fragment>;
        })}</tbody>
        <tfoot><tr>
          <td>Total · {properties.length} {properties.length===1?'Property':'Properties'}</td>
          <td>{money(totals.total)}</td><td>{money(totals.received)}</td><td>{money(totals.outstanding)}</td>
          {showLandlord && <td>{money(totals.payToLandlord||null)}</td>}
          <td className="payment-status">{totals.excess>0 && <span className="credit-value">Credit {money(totals.excess)}</span>}</td>
          <td/>
        </tr></tfoot>
      </table>
    </div>
    <div className="ledger-cards">
      {visible.map(property=><div key={property.id} className="property-mobile-card">
        <button className="expand-property" aria-expanded={expanded===property.id} onClick={()=>expand(property)}>
          <ChevronRight size={16}/><span><strong>{property.name}</strong><small>{property.manager || 'Unassigned'}</small></span>
          <span className="mobile-status"><PaymentStatus property={property}/></span>
        </button>
        <div className="mobile-property-amounts">
          <span><small>Expected</small><strong>{money(property.totalCents)}</strong></span>
          <span><small>Collected</small><strong>{money(collected(property))}</strong></span>
          <span><small>Outstanding</small><strong>{money(balance(property))}</strong></span>
        </div>
        {showLandlord && <LandlordPayout property={property} mobile/>}
        {expanded===property.id && details(property)}
        {actions(property,true)}
      </div>)}
      <div className="ledger-mobile-total">{properties.length} {properties.length===1?'Property':'Properties'} · {money(totals.outstanding)} Outstanding</div>
    </div>
  </>}</Page>;
}
