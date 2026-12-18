// A receipt and its financial changes commit in one Sheets batch. The next
// named range ID is deterministic: two writers reading the same generation
// cannot both add it. No reliance on per-worker or workflow static data.
const journalTitle = '_Castle n8n';
const journalMarker = 'Castle AR receipts v1';
const journalSize = 800;
function generationId(sequence) {
  return 'castle_ar_' + sequence;
}

function readJournal(book) {
  const sheet = book.getSheetByName(journalTitle);
  if (!sheet) return { sequence: 0, usage: {}, receipts: [] };
  const range = sheet.getRange(1, 1, Math.max(1, sheet.getLastRow()), 4);
  const [[marker, sequence, usage], ...receipts] = range.getValues();
  if (marker !== journalMarker || !Number.isSafeInteger(sequence) || sequence < 1 ||
      sheet.getMaxRows() < journalSize + 1 || sheet.getMaxColumns() !== 4 ||
      sheet.getLastRow() > journalSize + 1 || range.getFormulas().some(row => row.some(Boolean))) {
    castleThrow('SOURCE_DATA', 'The reserved ' + journalTitle + ' tab is incompatible. Preserve it and check the workflow setup.');
  }
  return { sequence, usage: JSON.parse(usage), receipts, sheetId: sheet.getSheetId() };
}

function reserveQuestion(journal, configured) {
  const now = Date.now(), day = new Date(now).toISOString().slice(0, 10), minute = Math.floor(now / 60000);
  const usage = journal.usage;
  const daily = usage.day === day ? usage.daily : 0, recent = usage.minute === minute ? usage.recent : 0;
  const limit = Number.isInteger(configured) && configured > 0 ? Math.min(configured, 500) : 40;
  if (daily >= limit || recent >= 6) castleThrow('AI_LIMIT', 'The shared AI usage limit has been reached. Try again later.');
  journal.usage = { day, minute, daily: daily + 1, recent: recent + 1 };
}

function withReceipt(book, journal, requests, body, kind) {
  const guard = [], next = journal.sequence + 1;
  let sheetId = journal.sheetId;
  if (sheetId === undefined) {
    const used = new Set(book.getSheets().map(sheet => sheet.getSheetId()));
    for (const item of requests) if (item.addSheet) used.add(item.addSheet.properties.sheetId);
    sheetId = 2000000;
    while (used.has(sheetId)) sheetId++;
    guard.push({ addSheet: { properties: { sheetId, title: journalTitle, hidden: true,
      gridProperties: { rowCount: journalSize + 1, columnCount: 4 } } } });
  }
  const namedRangeId = generationId(next);
  guard.push({ addNamedRange: { namedRange: { namedRangeId, name: namedRangeId,
    range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 } } } });
  if (journal.sequence) guard.push({ deleteNamedRange: { namedRangeId: generationId(journal.sequence) } });
  function update(rowIndex, values) {
    return { updateCells: { start: { sheetId, rowIndex, columnIndex: 0 },
      rows: [{ values: values.map(castleValue) }], fields: 'userEnteredValue' } };
  }
  guard.push(update(0, [journalMarker, next, JSON.stringify(journal.usage)]));
  guard.push(update(1 + (journal.sequence % journalSize),
    [body.requestId, castleHash(JSON.stringify(body)), Date.now(), kind]));
  return { requests: guard.concat(requests) };
}
