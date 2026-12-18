// Only the Settings node can supply a workbook ID, model or usage limit.
// A second read after a write is strictly a receipt lookup and refresh.
function executeCastle(config, data, responses, commit) {
  const body = config.request;
  const saved = commit && commit.spreadsheetId === config.spreadsheetId && Array.isArray(commit.replies);
  const reply = value => ({ route: 'respond', reply: value });
  const failedRefresh = () => reply(castleError('SAVED_REFRESH_FAILED',
    'The changes were saved, but the sheet could not be refreshed. Refresh to view them. Do not submit the same changes again.'));
  const unknown = () => reply(castleError('WRITE_UNCONFIRMED',
    'Google did not confirm this save. Check the sheet before submitting it again.'));
  try {
    if (!data || data.spreadsheetId !== config.spreadsheetId || !Array.isArray(data.sheets)) {
      if (commit) return saved ? failedRefresh() : unknown();
      return reply(castleError('SHEETS_UNAVAILABLE', 'Could not read the configured spreadsheet. Check Google Sheets access and the n8n connection.'));
    }
    workbook = castleBookFromSheets(data);
    const snapshot = () => reply({ ok: true, snapshot: castleRead().snapshot });
    if (body.action === 'read') return snapshot();
    const journal = readJournal(workbook);
    const existing = journal.receipts.find(row => row[0] === body.requestId);
    if (body.action === 'status') {
      return existing && existing[3] === 'save' ? snapshot() : reply({ ok: true, pending: true });
    }
    const assistant = body.operation === 'assistant';
    if (existing) {
      if (existing[1] !== castleHash(JSON.stringify(body))) {
        castleThrow('REQUEST_ID_REUSED', 'This request ID was already used with different data.');
      }
      if (!assistant && existing[3] === 'save') return snapshot();
      castleThrow('REQUEST_ID_REUSED', 'This assistant request has already been submitted.');
    }
    if (commit) {
      // The generation belongs to the original plan, not the browser.
      if (saved) return failedRefresh();
      if (commit.error?.code === 400) {
        if (journal.sequence !== commit.sequence) {
          castleThrow('BUSY', 'Another request was saved first. Review the latest records and try again.');
        }
        castleThrow('WRITE_REJECTED', 'Google Sheets rejected the batch. Review the sheet layout and workflow settings.');
      }
      if ([401,403,404,429].includes(commit.error?.code)) {
        castleThrow('WRITE_REJECTED', 'Google Sheets declined this save. Check permissions and quota.');
      }
      return unknown();
    }
    if (assistant) {
      const step = castleAssistantStep(body, responses, config.model);
      if (step.reply) return reply(step.reply);
      if (responses.length) return { route: 'ask', ...step };
      reserveQuestion(journal, config.dailyLimit);
      return { route: 'write', ...step, batch: withReceipt(workbook, journal, [], body, 'assistant') };
    }
    castleKeys(body, ['requestId', 'revision', 'changes']);
    if (typeof body.revision !== 'string' || !/^[a-f0-9]{64}$/.test(body.revision)) {
      castleThrow('VALIDATION', 'A valid sheet revision is required.');
    }
    if (!Array.isArray(body.changes) || !body.changes.length || body.changes.length > 500) {
      castleThrow('VALIDATION', 'Provide between 1 and 500 changes.');
    }
    const current = castleRead();
    if (current.snapshot.revision !== body.revision) {
      castleThrow('CONFLICT', 'The sheet changed since you loaded it. Refresh and review your changes before saving.');
    }
    const requests = castleBuildRequests(body.changes, current);
    return { route: 'write', sequence: journal.sequence, batch: withReceipt(workbook, journal, requests, body, 'save') };
  } catch (error) {
    if (saved) return failedRefresh();
    return reply(castleCaught(error));
  }
}

const settings = $('Castle Settings').first(0, 0).json;
const input = $input.first().json;
const continuation = Array.isArray(input.responses);
const original = continuation ? $('Read Workbook').first(0, 0).json : input;
const refresh = $runIndex > 0 && !continuation;
const commit = refresh ? { ...$('Commit Batch').first(0, 0).json, sequence: $('Check Commit').first(0, 0).json.sequence } : null;
return [{ json: executeCastle(settings, original, continuation ? input.responses : [], commit) }];
