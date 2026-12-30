import {extractBankDetails} from './bank-details.ts';

function payoutBankDetails(value:unknown,currency:string){
 const account=extractBankDetails(value);
 if(!account)return '';
 const sourceCurrency=String(value).match(/\(([A-Z]{3})\)\s*$/i)?.[1].toUpperCase();
 if(sourceCurrency&&sourceCurrency!==currency)throw new Error('The receiving bank currency differs from the payout currency. Review the source export.');
 if(!/^[A-Z]{3}$/.test(currency))throw new Error('Enter a valid source payout currency.');
 return account+' ('+currency+')';
}
function samePayoutAccount(existing:string|undefined,current:string){
 return !current||existing===current||!!existing&&current.replace(/ \([A-Z]{3}\)$/,'')===existing;
}
import { parseMoney } from './domain.ts';
import { airbnbColumns, buildImportPreview, normalizePropertyName, isTotal, MAX_IMPORT_ROWS } from './import.ts';
import type { ImportCell, ImportOptions, ImportPreview, ImportSheet, PreviewRow } from './import.ts';
import type { Change, InitialPayment, Month, Payment, Property } from './types.ts';

export interface PropertyImportOptions extends ImportOptions {
  targetAr?:boolean;
  airbnbRecipient?: 'castle' | 'owner' | ''; propertyName: string; manager: string; total: string; airbnbSlot: 'auto' | '1' | '2' | '3';
}
export interface PropertyPreviewRow extends PreviewRow { bankDetails?: string; payoutDate?: string; bundleCents?: number; slot?: number }
export interface PropertyImportPreview extends ImportPreview { rows: PropertyPreviewRow[]; newProperty: boolean; totalCents: number; propertyName: string }
const text = (value: unknown) => value == null ? '' : String(value).trim();

type AirbnbColumns = ReturnType<typeof airbnbColumns>;
export function isAirbnbSheet(sheet: ImportSheet, headerRow: number | null): boolean {
  return airbnbColumns(sheet, headerRow).recognized;
}
function validName(value: string, label: string) {
  const name = value.trim();
  if (!name || name.length > 160 || /^[=+@-]/.test(name) || /[\u0000-\u001f\u007f]/.test(name)) throw new Error(`Enter a valid ${label} (1–160 characters, without formula markers).`);
  return name;
}
function amount(cell: ImportCell | undefined, label: string): number {
  if (!cell || cell.error || cell.isDate || /%/.test(cell.format ?? '') || (cell.formula && typeof cell.value !== 'number')) throw new Error(`${label}: enter a valid numeric amount.`);
  const cents = parseMoney(cell.value);
  if (cents === null) throw new Error(`${label}: amount is missing.`);
  return cents;
}
function payoutDate(cell: ImportCell | undefined): string {
  if (cell?.error || cell?.formula) throw new Error('Invalid payout date.');
  const raw = cell?.value instanceof Date ? cell.value.toISOString().slice(0, 10) : text(cell?.value);
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  const iso = match ? `${match[3]}-${match[1].padStart(2, '0')}-${match[2].padStart(2, '0')}` : raw;
  const date = new Date(`${iso}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso < '1900-01-01' || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) throw new Error('Payout date must be a valid MM/DD/YYYY or YYYY-MM-DD date.');
  return iso;
}
const hasBankEvidence = (payment:Payment) => !!(payment.receivedBy==='owner' || payment.verifiedByDaisy ||
  payment.verifiedBySystem || payment.bankCents !== null || payment.bankDate || payment.bankDetails);
export const hasPaymentEvidence = (payment:Payment) => hasBankEvidence(payment) || payment.bundleCents !== null || !!payment.payoutDate;
const emptyPayment = (payment:Payment) => payment.amountCents===null && !hasPaymentEvidence(payment);

/** Plain files cannot identify a specific receipt. Ignore unused legacy slots. */
export function paymentTargets(property:Property,type:Payment['type']) {
  const slots = property.payments.filter(p=>p.type===type);
  const filled = slots.filter(p=>!emptyPayment(p));
  return filled.length ? filled : slots.slice(0,1);
}
export function propertyColumns(headers:string[]) {
  const explicit = headers.flatMap((header,index)=>
    /^(?:(?:property|villa|listing|unit)(?: name| address)?|address)$/.test(header) ? [index] : []);
  return explicit.length ? explicit : headers.flatMap((header,index)=>header==='name' ? [index] : []);
}

function singlePropertyColumn(sheet:ImportSheet,options:PropertyImportOptions,headers:string[]) {
  const recognized = propertyColumns(headers);
  if (recognized.length>1) throw new Error('Several property columns were found. Choose Match By Property Name and select the correct column.');
  const column = recognized[0] ?? options.nameColumn;
  if (!recognized.length) return column;
  if (column===options.amountColumn) throw new Error('Choose an amount column separate from the property names.');
  const names = new Set<string>();
  for (const row of sheet.rows.slice((options.headerRow??-1)+1)) {
    const label = text(row[column]?.value);
    if (label && !isTotal(label) && text(row[options.amountColumn]?.value)) names.add(normalizePropertyName(label));
    if (names.size>1) throw new Error('This file contains amounts for multiple properties. Choose Match By Property Name to review each property separately.');
  }
  return column;
}

export function buildPropertyImportPreview(month: Month, sheet: ImportSheet, options: PropertyImportOptions): PropertyImportPreview {
  if (sheet.error) throw new Error(sheet.error);
  if (sheet.rows.length > MAX_IMPORT_ROWS) throw new Error('This worksheet exceeds 10,000 rows. Split it into smaller files.');
  if (options.headerRow !== null && (!Number.isInteger(options.headerRow) || options.headerRow < 0 || options.headerRow >= sheet.rows.length)) throw new Error('Choose a valid header row.');
  const columns = airbnbColumns(sheet, options.headerRow);
  if (columns.duplicate) throw new Error(`Duplicate Airbnb header “${columns.duplicate}”. Keep one column with this name.`);
  if (columns.recognized && options.airbnbRecipient === '') throw new Error('Choose whether Airbnb paid Castle or the owner.');
  const name = validName(options.propertyName, 'property name');
  const enteredTotal = parseMoney(options.total);
  const bundleOnly = !options.targetAr && columns.recognized && (enteredTotal === null || enteredTotal === 0);
  const matches = month.properties.filter(property => !!property.bundleOnly === bundleOnly && normalizePropertyName(property.name) === normalizePropertyName(name));
  if (matches.length > 1) throw new Error('More than one database property has this name. Rename it before importing.');
  const existing = matches[0];
  const totalCents = bundleOnly ? 0 : enteredTotal;
  if (totalCents === null || totalCents < 0) throw new Error('Enter zero or more for Owner Payable.');
  const manager = existing?.manager ?? validName(options.manager, 'property manager');
  const property: Property = existing ?? { id: 'new-import-property', name, manager, totalCents, payments: (['Airbnb', 'Airbnb', 'Airbnb', 'Vrbo', 'Owner'] as const).map((type, index) => ({ id: `new-import-payment-${index}`, type, amountCents: null, payoutDate: '', bundleCents: null, bankDate: '', bankCents: null, verifiedByDaisy: false })) };
  let rows: PropertyPreviewRow[];
  let changes: Change[];
  if (columns.recognized) {
    ({ rows, changes } = isReservationExport(sheet, options.headerRow!, columns)
      ? airbnbReservationPreview(property, sheet, options, columns)
      : airbnbPreview(property, sheet, options, columns));
    // A full Airbnb export can replace unverified platform details. Bank evidence
    // and checked receipts still require an individual review.
    for (const change of changes) {
      if (change.kind!=='updatePayment') continue;
      const before = property.payments.find(payment=>payment.id===change.paymentId);
      if (before && hasBankEvidence(before)) throw new Error('This Airbnb payment has bank, recipient or verification details. Review it in the property record.');
    }
  } else {
    if (columns.paidOut >= 0 || columns.arrival >= 0) throw new Error('Incomplete Airbnb headers. Include Type, Amount, Paid out, Currency and either Arriving by date or Date.');
    if (options.destination === 'total') throw new Error('Choose a payment destination. Enter Owner Payable manually.');
    const sourceColumn=singlePropertyColumn(sheet,options,columns.headers);
    // Use a synthetic name column so uploaded listing names never select a database property.
    const nameColumn = sheet.rows.reduce((max, row) => Math.max(max, row.length), 0);
    const mappedSheet = { ...sheet, rows: sheet.rows.map(row => {
      const cells = row.slice();
      const label = sourceColumn < 0 ? row.find(cell => isTotal(text(cell?.value))) : row[sourceColumn];
      const sourceName = text(label?.value);
      cells[nameColumn] = { value: isTotal(sourceName) ? sourceName : property.name };
      return cells;
    }) };
    const type = options.destination.startsWith('Airbnb') ? 'Airbnb' : options.destination === 'Vrbo' ? 'Vrbo' : 'Owner';
    const slot = type === 'Airbnb' ? Number(options.destination.slice(-1)) - 1 : 0;
    const candidates = type==='Airbnb' ? property.payments.filter(payment=>payment.type===type) : paymentTargets(property,type);
    if (type!=='Airbnb' && candidates.length>1) throw new Error(`Multiple ${type} payments exist. Choose the specific payment in the property record.`);
    const mappedProperty = { ...property, payments: candidates };
    const temporaryIds = new Set<string>();
    while (mappedProperty.payments.filter(payment => payment.type === type).length <= slot) {
      const id = `manual-import-${mappedProperty.payments.length}`;
      temporaryIds.add(id);
      mappedProperty.payments.push({ id, type, amountCents: null, payoutDate: '', bundleCents: null, bankDate: '', bankCents: null, verifiedByDaisy: false });
    }
    ({ rows, changes } = buildImportPreview({ ...month, properties: [mappedProperty] }, mappedSheet, { ...options, nameColumn }));
    for (const row of rows) {
      if (sourceColumn>=0) row.name=text(sheet.rows[row.sourceRow-1][sourceColumn]?.value);
    }
    const target = candidates[slot];
    if (target && hasPaymentEvidence(target) && changes.length) {
      if (rows.some(row=>row.status==='ready' && row.proposedCents!==target.amountCents))
        throw new Error('This payment has payout, recipient or verification details. Review it in the property record.');
      changes=[];
      for (const row of rows) if (row.status==='ready') {
        row.status='skipped';
        row.reason='Already imported; unchanged.';
      }
    }
    changes = changes.map(change => change.kind === 'updatePayment' && temporaryIds.has(change.paymentId)
      ? { kind: 'appendPayments', propertyId: property.id, payments: [{ amountCents: change.fields.amountCents!, type }] }
      : change);
    if (changes.some(change => change.kind === 'appendPayments')) rows.forEach(row => { if (row.status === 'ready') row.reason = `Append new ${type} payment row.`; });
  }
  // No property/total is saved when there are no usable payment rows.
  const usable = rows.some(row => row.status === 'ready' || row.reason === 'Already imported; unchanged.');
  if (usable && !existing) {
    const initialPayments: InitialPayment[] = changes.flatMap(change => change.kind === 'updatePayment' ? [{ ...(change.fields.receivedBy?{receivedBy:change.fields.receivedBy}:{}), ...(change.fields.bankDetails ? {bankDetails:change.fields.bankDetails} : {}), index: property.payments.findIndex(payment => payment.id === change.paymentId), amountCents: change.fields.amountCents!, ...(change.fields.payoutDate !== undefined ? { payoutDate: change.fields.payoutDate } : {}), ...(change.fields.bundleCents != null ? { bundleCents: change.fields.bundleCents } : {}) }] : []);
    const additionalPayments = changes.flatMap(change => change.kind === 'appendPayments' ? change.payments : []);
    changes = [{ kind: 'addProperty', monthId: month.id, name, manager, totalCents, ...(bundleOnly ? {bundleOnly:true} : {}), initialPayments, ...(additionalPayments.length ? { additionalPayments } : {}) }];
  } else if (usable && existing && existing.totalCents !== totalCents) changes.unshift({ kind: 'setTotal', propertyId: property.id, amountCents: totalCents });
  return { rows, changes, newProperty: !existing, totalCents, propertyName: property.name,
    readyCount: rows.filter(row => row.status === 'ready').length, skippedCount: rows.filter(row => row.status === 'skipped').length,
    invalidCount: rows.filter(row => row.status === 'invalid').length, unmatchedCount: rows.filter(row => row.status === 'unmatched').length };
}

const reservationHeaders = ['confirmation code', 'booking date', 'start date', 'end date', 'nights', 'guest', 'listing'];

// Detailed reservation exports use their own mapper; retain the existing mapper
// for co-host exports and other previously supported Airbnb layouts.
function isReservationExport(sheet: ImportSheet, headerRow: number, columns: AirbnbColumns): boolean {
  return columns.date >= 0 && reservationHeaders.every(header => columns.headers.includes(header))
    && sheet.rows.slice(headerRow + 1).some(row => ['reservation', 'resolution payout'].includes(text(row[columns.type]?.value).toLowerCase()));
}

function airbnbReservationPreview(property: Property, sheet: ImportSheet, options: PropertyImportOptions, columns: AirbnbColumns): { rows: PropertyPreviewRow[]; changes: Change[] } {
  const required = reservationHeaders.map(name => ({name, index: columns.headers.indexOf(name)}));
  const rows: PropertyPreviewRow[] = [];
  const changes: Change[] = [];
  const payments = property.payments.filter(payment => payment.type === 'Airbnb').map(payment => ({ ...payment }));
  const usedSlots = new Set<number>();
  const listings = new Set<string>();
  const currencies = new Set<string>();
  let parent: ImportCell[] | undefined;
  let explicitSlot = options.airbnbSlot === 'auto' ? null : Number(options.airbnbSlot) - 1;
  if (explicitSlot !== null && ![0, 1, 2].includes(explicitSlot)) throw new Error('Choose a valid Airbnb payment slot.');
  sheet.rows.slice(options.headerRow! + 1).forEach((cells, index) => {
    const sourceRow = options.headerRow! + index + 2;
    if (cells.every(cell => !text(cell.value))) return;
    const type = text(cells[columns.type]?.value).toLowerCase();
    const row: PropertyPreviewRow = { sourceRow, name: text(cells[columns.listing]?.value), originalAmount: text(cells[columns.amount]?.value), status: 'skipped', reason: '' };
    rows.push(row);
    if (type === 'payout') {
      parent = cells;
      row.name = 'Payout bundle';
      row.originalAmount = text(cells[columns.paidOut]?.value);
      row.reason = 'Bundle details apply to qualifying reservations below; bundle is not added to collected payments.';
      return;
    }
    const resolutionPayout = type === 'resolution payout';
    if (type !== 'reservation' && !resolutionPayout) {
      row.reason = 'Not a reservation payment in this detailed export.';
      return;
    }
    const missing = required.find(({name,index}) => !(resolutionPayout && name === 'booking date') && (!text(cells[index]?.value) || cells[index]?.error));
    if (missing) {
      row.reason = `Missing or invalid ${missing.name}. Payment skipped.`;
      return;
    }
    if (!parent) throw new Error(`Row ${sourceRow}: payment has no preceding Payout row.`);
    if (payoutDate(cells[columns.date]) !== payoutDate(parent[columns.date])) {
      row.reason = 'Reservation date does not match its preceding payout date; payment skipped.';
      return;
    }
    listings.add(normalizePropertyName(row.name));
    if (listings.size > 1) throw new Error('This file contains multiple Airbnb listings. Export one listing at a time and select its database property.');
    const currency = text(cells[columns.currency]?.value).toUpperCase();
    if (!currency || currency !== text(parent[columns.currency]?.value).toUpperCase()) throw new Error(`Row ${sourceRow}: payout and payment currencies must match.`);
    currencies.add(currency);
    if (currencies.size > 1) throw new Error('Import one currency at a time.');
    const bankDetails = payoutBankDetails(parent[columns.details]?.value,currency);
    const fields = {
      ...(options.airbnbRecipient?{receivedBy:options.airbnbRecipient}:{}),
      amountCents: amount(cells[columns.amount], `Row ${sourceRow} payment`),
      payoutDate: payoutDate(parent[columns.payoutDate]),
      bundleCents: amount(parent[columns.paidOut], `Row ${sourceRow} payout bundle`),
      ...(bankDetails ? { bankDetails } : {}),
    };
    // Consume each matching saved row once so equal-value reservations remain
    // separate, while repeating the same upload remains idempotent.
    const duplicate = payments.findIndex((payment, slot) => !usedSlots.has(slot) && (payment.receivedBy??'castle')===(options.airbnbRecipient||'castle') && payment.amountCents === fields.amountCents && payment.payoutDate === fields.payoutDate && payment.bundleCents === fields.bundleCents && (!payment.bankDetails || samePayoutAccount(payment.bankDetails,bankDetails)));
    let slot = explicitSlot === null ? (duplicate >= 0 ? duplicate : payments.findIndex(emptyPayment)) : explicitSlot++;
    const append = slot < 0 || !payments[slot];
    if (append) {
      slot = payments.length;
      payments.push({ id: `reservation-append-${slot}`, type: 'Airbnb', amountCents: null, payoutDate: '', bundleCents: null, bankDate: '', bankCents: null, verifiedByDaisy: false });
    }
    const payment = payments[slot];
    const unchanged = (payment.receivedBy??'castle')===(options.airbnbRecipient||'castle') && payment.amountCents === fields.amountCents && payment.payoutDate === fields.payoutDate && payment.bundleCents === fields.bundleCents && samePayoutAccount(payment.bankDetails,bankDetails);
    Object.assign(row, fields, { propertyId: property.id, propertyName: property.name, currentCents: payment.amountCents, proposedCents: fields.amountCents, slot: slot + 1, status: unchanged ? 'skipped' : 'ready', reason: unchanged ? 'Already imported; unchanged.' : `${append ? 'Append new Airbnb payment row' : 'Airbnb payment'} ${slot + 1}.` });
    usedSlots.add(slot);
    if (!unchanged) {
      if (append) {
        const pending = changes.find(change => change.kind === 'appendPayments');
        if (pending?.kind === 'appendPayments') pending.payments.push(fields);
        else changes.push({ kind: 'appendPayments', propertyId: property.id, payments: [fields] });
      } else changes.push({ kind: 'updatePayment', paymentId: payment.id, fields });
      Object.assign(payment, fields);
    }
  });
  return { rows, changes };
}

function airbnbPreview(property: Property, sheet: ImportSheet, options: PropertyImportOptions, columns: AirbnbColumns): { rows: PropertyPreviewRow[]; changes: Change[] } {
  const rows: PropertyPreviewRow[] = [];
  const groups: { bankDetails:string; payoutDate: string; bundleCents: number; currency: string; rows: PropertyPreviewRow[] }[] = [];
  let group: typeof groups[number] | undefined;
  const listings = new Set<string>();
  const currencies = new Set<string>();
  sheet.rows.slice(options.headerRow! + 1).forEach((cells, index) => {
    const sourceRow = options.headerRow! + index + 2;
    if (cells.every(cell => !text(cell.value))) return;
    const type = text(cells[columns.type]?.value).toLowerCase();
    if (type === 'payout') {
      const currency = text(cells[columns.currency]?.value).toUpperCase();
      group = {
        bankDetails: payoutBankDetails(cells[columns.details]?.value, currency),
        payoutDate: payoutDate(cells[columns.payoutDate]),
        bundleCents: amount(cells[columns.paidOut], `Row ${sourceRow} payout bundle`),
        currency, rows: [],
      };
      groups.push(group);
      rows.push({ sourceRow, name: 'Payout bundle', originalAmount: text(cells[columns.paidOut]?.value), status: 'skipped', reason: 'The following payments use this payout date and bundle. Only payment amounts count toward collections.', payoutDate: group.payoutDate, bundleCents: group.bundleCents });
      return;
    }
    if (!['co-host payout', 'reservation', 'adjustment', 'resolution payout', 'resolution adjustment'].includes(type)) throw new Error(`Row ${sourceRow}: unsupported Airbnb row type “${type}”. Import a payout export with its payment details.`);
    if (!group) throw new Error(`Row ${sourceRow}: payment has no preceding Payout row.`);
    const listing = text(cells[columns.listing]?.value);
    if (listing) listings.add(normalizePropertyName(listing));
    if (listings.size > 1) throw new Error('This file contains multiple Airbnb listings. Export one listing at a time and select its database property.');
    const currency = text(cells[columns.currency]?.value).toUpperCase();
    if (!currency || currency !== group.currency) throw new Error(`Row ${sourceRow}: payout and payment currencies must match.`);
    currencies.add(currency);
    if (currencies.size > 1) throw new Error('Import one currency at a time.');
    const amountCents = amount(cells[columns.amount], `Row ${sourceRow} payment`);
    const row: PropertyPreviewRow = { sourceRow, name: listing || property.name, originalAmount: text(cells[columns.amount]?.value), propertyId: property.id, propertyName: property.name, amountCents, payoutDate: group.payoutDate, bundleCents: group.bundleCents, bankDetails:group.bankDetails, status: 'ready', reason: '' };
    group.rows.push(row); rows.push(row);
  });
  if (!groups.length || groups.some(group => !group.rows.length)) throw new Error('Every Payout row needs at least one payment detail row.');
  const payments = property.payments.filter(payment => payment.type === 'Airbnb').map(payment => ({ ...payment }));
  const changes: Change[] = [];
  let explicitSlot = options.airbnbSlot === 'auto' ? null : Number(options.airbnbSlot) - 1;
  if (explicitSlot !== null && ![0, 1, 2].includes(explicitSlot)) throw new Error('Choose a valid Airbnb payment slot.');
  for (const group of groups) {
    const amountCents = group.rows.reduce((sum, row) => sum + row.amountCents!, 0);
    if (!Number.isSafeInteger(amountCents) || Math.abs(amountCents) > 999999999999) throw new Error('Combined payment amount is too large.');
    const fields = { ...(options.airbnbRecipient?{receivedBy:options.airbnbRecipient}:{}), ...(group.bankDetails?{bankDetails:group.bankDetails}:{}), amountCents, payoutDate: group.payoutDate, bundleCents: group.bundleCents };
    const duplicate = payments.findIndex(payment => (payment.receivedBy??'castle')===(options.airbnbRecipient||'castle') && payment.amountCents === amountCents && payment.payoutDate === group.payoutDate && payment.bundleCents === group.bundleCents && (!payment.bankDetails||samePayoutAccount(payment.bankDetails,group.bankDetails)));
    let slot = explicitSlot === null ? (duplicate >= 0 ? duplicate : payments.findIndex(emptyPayment)) : explicitSlot++;
    const append = slot < 0 || !payments[slot];
    if (append) {
      slot = payments.length;
      payments.push({ id: `import-append-${slot}`, type: 'Airbnb', amountCents: null, payoutDate: '', bundleCents: null, bankDate: '', bankCents: null, verifiedByDaisy: false });
    }
    const payment = payments[slot];
    const unchanged = (payment.receivedBy??'castle')===(options.airbnbRecipient||'castle') && payment.amountCents === amountCents && payment.payoutDate === group.payoutDate && payment.bundleCents === group.bundleCents && samePayoutAccount(payment.bankDetails,group.bankDetails);
    group.rows.forEach(row => { row.currentCents = payment.amountCents; row.proposedCents = amountCents; row.slot = slot + 1; row.status = unchanged ? 'skipped' : 'ready'; row.reason = unchanged ? 'Already imported; unchanged.' : `${append ? 'Append new Airbnb payment row' : 'Airbnb payment'} ${slot + 1}${group.rows.length > 1 ? `; sums ${group.rows.length} detail rows` : ''}.`; });
    if (!unchanged) {
      if (append) {
        const pending = changes.find(change => change.kind === 'appendPayments');
        if (pending?.kind === 'appendPayments') pending.payments.push(fields);
        else changes.push({ kind: 'appendPayments', propertyId: property.id, payments: [fields] });
      } else changes.push({ kind: 'updatePayment', paymentId: payment.id, fields });
      Object.assign(payment, fields);
    }
  }
  return { rows, changes };
}
