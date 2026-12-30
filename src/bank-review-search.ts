import type { BankDeposit } from './bank-statement';
import { money } from './domain.ts';

// Let the same amount match whether typed as 1,250.00, $1250 or 1250.00.
const normalize = (value: string) => value.toLowerCase().replace(/[$,]/g, '').trim();

export function reviewSearch(query: string) {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  return (...parts: (string | undefined)[]) => {
    if (!terms.length) return true;
    const text = normalize(parts.join(' '));
    return terms.every(term => text.includes(term));
  };
}

export function depositSearch(query: string) {
  const matches = reviewSearch(query);
  return (deposit: BankDeposit, ...extra: (string | undefined)[]) =>
    matches(deposit.source, deposit.sheet, deposit.ownerName, deposit.reference, deposit.date,
      deposit.account, deposit.currency, money(deposit.amountCents), deposit.description,
      deposit.propertyReference, deposit.statementTarget?.property, deposit.statementTarget?.month, deposit.serviceMonth, deposit.kind === 'owner' ? 'Owner' : deposit.platform ?? 'Airbnb', ...extra);
}
