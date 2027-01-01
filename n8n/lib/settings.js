// Set the generated SHA-256 verifier here in the private deployment only.
// The portable workflow denies statement access until this has been replaced.
const statementVerifier = '__CASTLE_STATEMENT_VERIFIER__';

// Change these server settings when connecting another workbook.
const config = {
  spreadsheetId: '__CASTLE_SHEET_ID__',
  model: 'gpt-4.1-mini',
  dailyLimit: 40
};

function parseRequest(incoming) {
  const payload = incoming?.payload ?? incoming;
  const body = typeof payload === 'string' ? JSON.parse(payload) : payload;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
  const limit = body.operation === 'assistant' ? 3000000 : 200000;
  if ((typeof payload === 'string' ? payload : JSON.stringify(body)).length > limit) throw new Error();
  if (body.action === 'read' && Object.keys(body).length === 1) return body;
  if (body.action === 'monthlyStatements' &&
      Object.keys(body).every(key => ['action', 'month', 'statementToken'].includes(key)) &&
      typeof body.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(body.month)) return body;
  if (Object.hasOwn(body, 'statementToken')) throw new Error();
  if (typeof body.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(body.requestId)) throw new Error();
  if (body.action === 'status' && Object.keys(body).length === 2) return body;
  if (body.action !== undefined || (body.operation !== undefined && body.operation !== 'assistant')) throw new Error();
  return body;
}

// Only the reporting period comes from the app. Preserve repeated fields[]
// parameters on HTTP Request 4.2 by encoding the complete URL here.
function statementUrl(month) {
  const names = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  const label = names[Number(month.slice(5)) - 1] + ' ' + month.slice(0, 4);
  const fields = ['Listing Internal Name (from Listing Name)', 'Owner Preferred Name (from Owner Name)',
    'Pay to Castle', 'Pay to Landlord', 'Payment Status', 'Payment Date'];
  // Coerce the linked record to the Billing Month display text before equality.
  const formula = '({Billing Month}&"")="' + label + '"';
  return 'https://api.airtable.com/v0/app0LLFblXol4l0vL/tblvjsIg5osOzmUkI?pageSize=100' +
    '&filterByFormula=' + encodeURIComponent(formula) +
    fields.map(field => '&fields%5B%5D=' + encodeURIComponent(field)).join('');
}
try {
  const request = parseRequest($input.first().json.body);
  if (request.action === 'monthlyStatements') {
    const { action, month, statementToken } = request;
    if (typeof statementToken !== 'string' || !/^[0-9a-f]{64}$/.test(statementToken) ||
        castleHash(statementToken) !== statementVerifier) {
      return [{ json: { route: 'respond', reply: { ok: false, error: {
        code: 'STATEMENT_ACCESS_REQUIRED', message: 'Enter the monthly statement access code.'
      } } } }];
    }
    return [{ json: { route: 'statements', request: { action, month }, statementUrl: statementUrl(month) } }];
  }
  return [{ json: { route: 'read', ...config, request } }];
} catch {
  return [{ json: { route: 'respond', reply: { ok: false, error: { code: 'BAD_REQUEST',
    message: 'Invalid or oversized Castle request. Check the request ID and payload.' } } } }];
}
