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
  if (typeof body.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(body.requestId)) throw new Error();
  if (body.action === 'status' && Object.keys(body).length === 2) return body;
  if (body.action !== undefined || (body.operation !== undefined && body.operation !== 'assistant')) throw new Error();
  return body;
}
try {
  const request = parseRequest($input.first().json.body);
  return [{ json: { route: 'read', ...config, request } }];
} catch {
  return [{ json: { route: 'respond', reply: { ok: false, error: { code: 'BAD_REQUEST',
    message: 'Invalid or oversized Castle request. Check the request ID and payload.' } } } }];
}
