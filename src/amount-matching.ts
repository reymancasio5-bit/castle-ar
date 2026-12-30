import { buildImportPreview, airbnbColumns, isTotal, normalizePropertyName } from './import.ts';
import type { ImportOptions, ImportSheet } from './import.ts';
import type { BulkImportPreview } from './bulk-import.ts';
import type { Change, Month, Payment, Snapshot } from './types.ts';
import { prepareRecordChanges } from './record-save.ts';
import { ImportReviewRequired } from './import-save.ts';
import { hasPaymentEvidence, paymentTargets, propertyColumns } from './property-import.ts';

export const amountFields = [
  { value: 'total', label: 'Expected Amount (Owner Payable)' },
  { value: 'Owner', label: 'Owner Payment' },
  { value: 'Airbnb1', label: 'Airbnb Payment' },
  { value: 'Vrbo', label: 'Vrbo Payment' },
] as const;
export type AmountField = typeof amountFields[number]['value'];
export type RowChoices = Record<number, string | null>;
export interface MatchInput {
  fileName: string;
  sheet: ImportSheet;
  options: ImportOptions;
  choices: RowChoices;
}

/** Keep property names as text, including numeric names and leading zeroes. */
export function downloadAmountTemplate(month:Month) {
  const xlsx=window.XLSX;
  if (!xlsx) throw new Error('Excel support is still loading. Try again in a moment.');
  const names = month.properties.filter(property=>!property.bundleOnly)
    .map(property=>property.name).sort((a,b)=>a.localeCompare(b));
  const book = xlsx.utils.book_new();
  const sheet = xlsx.utils.aoa_to_sheet([['Property Name','Amount'],...names.map(name=>[name,''])]);
  sheet['!cols'] = [{wch:56},{wch:22}];
  sheet['!autofilter'] = {ref:'A1:B'+(names.length+1)};
  xlsx.utils.book_append_sheet(book,sheet,`AR Amounts ${month.month}`);
  xlsx.writeFile(book,`Castle-Amounts-${month.month}.xlsx`);
}
export const wrongTemplateMonth = (sheet:ImportSheet,month:Month) =>
  /^AR Amounts \d{4}-\d{2}$/.test(sheet.name) && sheet.name!==`AR Amounts ${month.month}`;

/** Suggest a column only when its label is unique. A generic Amount still needs a destination. */
export function suggestAmountColumns(sheet: ImportSheet, headerRow: number | null) {
  const {headers} = airbnbColumns(sheet, headerRow);
  const names = propertyColumns(headers);
  const fields = new Map<string, AmountField>([
    ['owner payable', 'total'], ['expected amount', 'total'], ['total expected', 'total'],
    ['owner payment', 'Owner'], ['airbnb payment', 'Airbnb1'], ['vrbo payment', 'Vrbo'],
  ]);
  const amounts = headers.flatMap((header, index) =>
    fields.has(header) || /^(?:amount|payment|payment amount|total amount|total due|fee)$/.test(header) ? [index] : []);
  const amountColumn = amounts.length === 1 ? amounts[0] : -1;
  return {
    nameColumn: names.length === 1 ? names[0] : -1,
    amountColumn,
    field: fields.get(headers[amountColumn]) ?? '',
  } as const;
}

/** Match ordinary amount lists only. Keep original row numbers and names for the reviewer. */
export function matchAmounts(month: Month, {fileName, sheet, options, choices}: MatchInput): BulkImportPreview {
  const {destination, headerRow, nameColumn, amountColumn} = options;
  if (wrongTemplateMonth(sheet,month))
    throw new Error('This template belongs to a different reporting month. Select that month before importing.');
  const headers = airbnbColumns(sheet, headerRow);
  if (headers.recognized || headers.paidOut >= 0 || headers.arrival >= 0)
    throw new Error('Use the full Airbnb export with Type, Amount, Paid out, Currency and a payout date.');
  if (!amountFields.some(field => field.value === destination)) throw new Error('Choose a field to update.');
  const type: Payment['type'] | null = destination === 'total' ? null : destination === 'Owner' || destination === 'Vrbo' ? destination : 'Airbnb';
  const targets = new Map<string, Payment[]>();
  // Project one target per property into the existing money, duplicate and formula validator.
  // A missing target is represented locally and converted to an append below.
  const properties = month.properties.filter(p => !p.bundleOnly).map(property => {
    if (!type) return property;
    const payments = paymentTargets(property,type);
    targets.set(property.id, payments);
    if (payments.length) return {...property,payments};
    const empty: Payment = {id:'',type,amountCents:null,payoutDate:'',bundleCents:null,bankDate:'',bankCents:null,verifiedByDaisy:false};
    return {...property, payments:[empty]};
  });
  const rows = sheet.rows.map((row, index) => {
    const choice = choices[index + 1];
    if (choice === undefined || isTotal(String(row[nameColumn]?.value ?? ''))) return row;
    const copy = row.slice();
    if (choice === null) copy[amountColumn] = {value:''};
    else copy[nameColumn] = {value:choice};
    return copy;
  });
  const parsed = buildImportPreview({...month,properties}, {...sheet,rows}, options);
  const changes: Change[] = [];
  const handled = new Set<string>();
  const reviewRows = parsed.rows.map(row => {
    const source = sheet.rows[row.sourceRow - 1];
    const original = source[nameColumn]?.value;
    const amount = source[amountColumn];
    const result = {...row, fileName, fileIndex:0, name:String(original ?? '').trim(),
      originalAmount:amount?.formatted ?? String(amount?.value ?? '')};
    if (choices[row.sourceRow] === null) return {...result,reason:'Skipped by you.'};
    if (row.status !== 'ready' || row.proposedCents === undefined || !row.propertyId) return result;
    const payments = targets.get(row.propertyId) ?? [];
    const payment = payments[0];
    const amountCents = row.proposedCents;
    if (payments.length > 1) {
      return {...result,status:'invalid' as const,reason:`Multiple ${type} payments. Skip this row and edit the property individually.`};
    }
    if (row.currentCents === amountCents) return {...result,status:'skipped' as const,reason:'Already recorded.'};
    if (payment && hasPaymentEvidence(payment))
      return {...result,status:'invalid' as const,reason:'This payment has payout or verification details. Review it in the property record.'};
    if (!handled.has(row.propertyId)) {
      handled.add(row.propertyId);
      if (!type) changes.push({kind:'setTotal',propertyId:row.propertyId,amountCents});
      else if (!payment) changes.push({kind:'appendPayments',propertyId:row.propertyId,payments:[{type,amountCents}]});
      else changes.push({kind:'updatePayment',paymentId:payment.id,fields:{amountCents}});
    }
    if (!row.reason.includes('summed')) result.reason = type && !payment ? 'Add a payment row.' : 'Replace the current amount.';
    return result;
  });
  const count = (status: typeof reviewRows[number]['status']) => reviewRows.filter(row => row.status === status).length;
  return {rows:reviewRows, changes, readyCount:count('ready'),invalidCount:count('invalid'),
    unmatchedCount:count('unmatched'),skippedCount:count('skipped')};
}

/** Rebuild against the latest IDs. Only allow exactly the changes the user reviewed. */
export function prepareMatchedAmounts(original: Month, input: MatchInput, approved: Change[], latest: Snapshot) {
  const month = latest.months.find(candidate => candidate.id === original.id);
  if (!month) throw new Error('The selected month is no longer available.');
  try {
    const expected = prepareRecordChanges({...latest,months:[original]}, approved, latest);
    const fresh = matchAmounts(month, input);
    if (fresh.invalidCount || fresh.unmatchedCount || JSON.stringify(fresh.changes) !== JSON.stringify(expected))
      throw new Error('The matching records changed.');
    return fresh.changes;
  } catch (error) {
    throw new ImportReviewRequired(error instanceof Error ? error.message : 'The matching records changed.', month);
  }
}
