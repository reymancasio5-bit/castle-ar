const plan = $('Castle Engine').first(0, 0).json;
const result = $input.first().json;
if (!plan.aiRequest) {
  // Verify the receipt even when the HTTP response from Google was lost.
  return [{ json: { route: 'read', sequence: plan.sequence } }];
}
if (result.spreadsheetId === $('Castle Settings').first(0, 0).json.spreadsheetId && Array.isArray(result.replies)) {
  return [{ json: { route: 'ask', aiRequest: plan.aiRequest } }];
}
return [{ json: { route: 'respond', reply: { ok: false, error: { code: 'ASSISTANT_BUSY',
  message: 'Unable to reserve an assistant request. Try again shortly or check the Google Sheets connection.' } } } }];
