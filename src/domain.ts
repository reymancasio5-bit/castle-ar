import type { Payment, Property } from './types.ts';

export function parseMoney(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Enter a valid amount.');
  let raw = String(value).trim();
  if (!raw) return null;
  if (raw.startsWith('(') && raw.endsWith(')')) raw = '-' + raw.slice(1, -1).trim();
  raw = raw.replace(/^(-?)\s*(?:CAD|USD|C\$|US\$|\$|€|£)\s*/i, '$1');
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)) throw new Error('Use an amount like 1,234.56.');
  const number = Number(raw.replace(/,/g, ''));
  const cents = Math.sign(number) * Math.round((Math.abs(number) + Number.EPSILON) * 100);
  if (!Number.isSafeInteger(cents) || Math.abs(cents) > 999999999999) throw new Error('Amount is too large.');
  return Object.is(cents, -0) ? 0 : cents;
}
export const money = (cents: number | null) => cents === null ? '—' : (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const collected = (property: Property) => property.payments.reduce((sum, payment) => sum + (payment.receivedBy==='owner'?0:(payment.amountCents ?? 0)), 0);
// Keep the signed difference for allocation previews. A credit belongs to its property.
export const netBalance = (property: Property) => property.totalCents - collected(property);
export const balance = (property: Property) => Math.max(0, netBalance(property));
export const overpaid = (property: Property) => Math.max(0, -netBalance(property));

export function propertyStatus(property: Property) {
  const difference = netBalance(property);
  if (difference < 0) return 'Overpaid';
  if (difference === 0) return 'Paid';
  return difference < property.totalCents ? 'Partially Paid' : 'Unpaid';
}

export function portfolioTotals(properties: readonly Property[]) {
  let total = 0, received = 0, outstanding = 0, excess = 0, dueCount = 0, creditCount = 0;
  for (const property of properties) {
    if (property.bundleOnly) continue;
    const paid = collected(property);
    total += property.totalCents;
    received += paid;
    const difference = property.totalCents - paid;
    if (difference > 0) {
      outstanding += difference;
      dueCount++;
    } else if (difference < 0) {
      excess -= difference;
      creditCount++;
    }
  }
  // A small remaining receivable must not appear as 100% collected.
  const covered = Math.max(0, total - outstanding);
  const progress = !total ? 0 : !outstanding ? 100 : Math.min(99.99, Math.round(covered * 10000 / total) / 100);
  return {total, received, outstanding, excess, dueCount, creditCount, covered, progress};
}
export const systemStatus = (payment: Payment): 'Matched' | 'Mismatch' | 'Pending' | 'Owner Received' => payment.receivedBy==='owner'?'Owner Received':payment.verifiedBySystem === false ? (payment.bankDate && payment.bankCents !== null ? 'Mismatch' : 'Pending') : payment.verifiedBySystem && payment.bankCents !== null && payment.bankDate && payment.bankCents === payment.amountCents ? 'Matched' : payment.bundleCents === null || payment.bankCents === null ? 'Pending' : payment.bundleCents === payment.bankCents ? 'Matched' : 'Mismatch';
