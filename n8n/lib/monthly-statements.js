// All pages must succeed. A partial result could make an ambiguous payment
// appear unique. Keep provider errors and the original record fields private.
function cents(value) {
  if (value == null) return 0;
  if (typeof value !== 'number') throw new Error();
  const scaled = value * 100;
  const amount = Math.round(scaled);
  if (!Number.isSafeInteger(amount) || Math.abs(scaled - amount) > 1e-7) throw new Error();
  return amount;
}

function text(value) {
  if (value == null) return '';
  if (typeof value !== 'string') throw new Error();
  return value.trim();
}

// A lookup can be absent, a scalar or a list. Never choose a single listing
// or sender from a record that actually links to multiple candidates.
function lookup(value) {
  if (!Array.isArray(value)) return text(value);
  return value.length > 1 ? null : text(value[0]);
}

try {
  const { month } = $('Castle Settings').first(0, 0).json.request;
  const pages = $input.all();
  if (!pages.length) throw new Error();
  const ids = new Set(), offsets = new Set(), statements = [];
  for (const [index, item] of pages.entries()) {
    const { statusCode, body } = item.json;
    if (statusCode !== 200 || body?.error || !Array.isArray(body?.records)) throw new Error();
    if (index === pages.length - 1) {
      if (body.offset !== undefined) throw new Error();
    } else {
      if (typeof body.offset !== 'string' || !body.offset || offsets.has(body.offset)) throw new Error();
      offsets.add(body.offset);
    }
    for (const { id, fields } of body.records) {
      if (typeof id !== 'string' || !/^rec[A-Za-z0-9]+$/.test(id) || ids.has(id) ||
          !fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error();
      ids.add(id);
      const property = lookup(fields['Listing Internal Name (from Listing Name)']);
      const owner = lookup(fields['Owner Preferred Name (from Owner Name)']);
      if (!property || owner === null) continue;
      statements.push({
        id, property, owner,
        payToCastleCents: cents(fields['Pay to Castle']),
        payToLandlordCents: cents(fields['Pay to Landlord']),
        paymentStatus: text(fields['Payment Status']),
        paymentDate: text(fields['Payment Date'])
      });
    }
  }
  return [{ json: { reply: { ok: true, month, statements } } }];
} catch {
  return [{ json: { reply: { ok: false, error: { code: 'AIRTABLE_UNAVAILABLE',
    message: 'Could not verify all monthly statements. Check the Airtable connection and record fields.' } } } }];
}
