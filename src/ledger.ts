import type { Change, ImportedPayment, Payment, PaymentType, Property } from './types.ts';
import { balance, collected, money, parseMoney, propertyAmounts, propertyStatus } from './domain.ts';

// Old sheets can keep several unused payment slots per property. Keep a confirmed
// zero, dates and evidence visible even when no amount has been entered yet.
export function hasRecord(payment: Payment) {
  return payment.amountCents !== null || payment.bankCents !== null || payment.bundleCents !== null ||
    !!(payment.payoutDate || payment.bankDate || payment.bankDetails?.trim() || payment.verifiedByDaisy || payment.verifiedBySystem);
}

// The Sheets adapter encodes the grid ID and the one-based source row in record IDs.
export function paymentLocation(id: string, index: number) {
  const row = /^\d+:([1-9]\d*)$/.exec(id);
  return row ? 'Sheet Row '+row[1] : 'Payment '+(index+1);
}

export function propertyLink(url: string | undefined, property: Property) {
  const coords = /^(\d+):([1-9]\d*)$/.exec(property.id);
  const file = url?.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]+(?=\/|$)/);
  if (!file || !coords) return;
  const [,gid,row] = coords;
  return file[0]+'/edit#gid='+gid+'&range=A'+row+':L'+(Number(row)+property.payments.length+1);
}

const contains = (text: string, query: string) => text.toLowerCase().includes(query);
function matchesAmount(cents: number | null, query: string) {
  if (cents === null) return false;
  const amount = query.replace(/^(?:cad|usd|\$)\s*/,'').replace(/,/g,'');
  return /^-?[\d.]+$/.test(amount) && money(cents).replace(/,/g, '').includes(amount);
}

export function matchesPayment(payment: Payment, query: string) {
  return contains([payment.type, payment.bankDetails, payment.bankDate, payment.payoutDate].join(' '), query) ||
    [payment.amountCents, payment.bundleCents, payment.bankCents].some(cents => matchesAmount(cents, query));
}

export function matchesProperty(property: Property, owners: string, query: string, includeTotals = true) {
  if (!query || contains([property.name, property.manager, owners].join(' '), query)) return true;
  if (!includeTotals) return false;
  const {received, payToLandlord, difference} = propertyAmounts(property);
  return [property.totalCents, received, payToLandlord, Math.abs(difference)].some(cents => matchesAmount(cents, query));
}

export const ledgerColumns = {
  Property: (property: Property) => property.name,
  Expected: (property: Property) => property.totalCents,
  Collected: collected,
  Outstanding: balance,
  'Pay To Landlord': (property: Property) => propertyAmounts(property).payToLandlord,
  Status: propertyStatus,
};

export type Sort = {column: keyof typeof ledgerColumns; ascending: boolean};

export function sortedProperties(properties: Property[], sort?: Sort) {
  if (!sort) return properties;
  const read = ledgerColumns[sort.column];
  return [...properties].sort((a,b) => {
    const left = read(a), right = read(b);
    const difference = typeof left === 'number' && typeof right === 'number'
      ? left - right : String(left).localeCompare(String(right), undefined, {numeric:true});
    return sort.ascending ? difference : -difference;
  });
}

export type ManualPayment = {
  type: PaymentType | '';
  amount: string;
  payoutDate: string;
  bundle: string;
  bankDetails: string;
  directToOwner: boolean;
};

export function preparePayment(property: Property, draft: ManualPayment) {
  const {type, payoutDate, directToOwner} = draft;
  if (!type || (property.bundleOnly && type !== 'Airbnb')) throw new Error('Choose a payment source.');
  if (directToOwner && type !== 'Airbnb') throw new Error('Only Airbnb supports payments directly to an owner.');
  const amountCents = parseMoney(draft.amount);
  if (amountCents === null || amountCents <= 0) throw new Error('Enter an amount greater than zero.');
  const bundleCents = parseMoney(draft.bundle);
  if (bundleCents !== null && bundleCents <= 0) throw new Error('Enter a positive bundle amount or leave it blank.');
  if (payoutDate && (!/^\d{4}-\d{2}-\d{2}$/.test(payoutDate) || !Number.isFinite(Date.parse(payoutDate)) ||
      new Date(payoutDate).toISOString().slice(0,10) !== payoutDate)) throw new Error('Enter a valid payout date.');
  const payment: ImportedPayment = {type, amountCents};
  if (payoutDate) payment.payoutDate = payoutDate;
  if (bundleCents !== null) payment.bundleCents = bundleCents;
  if (draft.bankDetails.trim()) payment.bankDetails = draft.bankDetails.trim();
  if (directToOwner) payment.receivedBy = 'owner';
  const change: Change = {kind:'appendPayments',propertyId:property.id,payments:[payment]};
  const projected: Payment = {id:'preview',payoutDate:'',bundleCents:null,bankCents:null,bankDate:'',verifiedByDaisy:false,...payment,type};
  const preview = propertyAmounts({...property,payments:[...property.payments,projected]});
  const possibleDuplicate = property.payments.some(row => row.type === type && row.amountCents === amountCents &&
    (row.receivedBy === 'owner') === directToOwner && (!payoutDate || !row.payoutDate || row.payoutDate === payoutDate));
  return {change, preview, possibleDuplicate};
}
