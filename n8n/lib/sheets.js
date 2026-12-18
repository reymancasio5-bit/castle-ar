// The shared validators expect Date objects in the spreadsheet's time zone. Sheets
// serial numbers encode local wall time (including fractions of a day) since 1899-12-30.
const castleSheetClocks = new Map();
function castleSheetParts(date, timezone) {
  let clock = castleSheetClocks.get(timezone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone.replace(/^(?:GMT|UTC)(?=[+-])/, ''),
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    castleSheetClocks.set(timezone, clock);
  }
  const parts = {};
  for (const part of clock.formatToParts(date)) parts[part.type] = part.value;
  return parts;
}

function castleSheetDateText(date, timezone) {
  const p = castleSheetParts(date, timezone);
  return [p.year, p.month, p.day].join('-');
}

function castleSheetDate(serial, timezone) {
  const wall = Date.UTC(1899, 11, 30) + Math.round(serial * 86400000);
  const instant = new Date(wall);
  // Recheck the offset in case the conversion crossed a daylight-saving boundary.
  for (let i = 0; i < 3; i++) {
    const p = castleSheetParts(instant, timezone);
    const observed = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, instant.getUTCMilliseconds());
    if (wall === observed) break;
    instant.setTime(instant.getTime() + wall - observed);
  }
  return instant;
}

function castleSheetCellValue(cell, timezone) {
  const value = cell?.effectiveValue ?? cell?.userEnteredValue;
  if (!value) return '';
  if (value.errorValue) return cell.formattedValue || '#ERROR!';
  if (value.numberValue !== undefined) {
    const kind = cell.effectiveFormat?.numberFormat?.type;
    if (kind === 'DATE' || kind === 'DATE_TIME' || kind === 'TIME') return castleSheetDate(value.numberValue, timezone);
    return value.numberValue;
  }
  return value.boolValue ?? value.stringValue ?? '';
}

// A grid can contain several zero-based blocks. Ignore formatting-only trailing
// rows but retain formulas with blank results, hidden rows, zero and FALSE.
function castleSheetGrid(sheet) {
  const cells = [], metadata = [];
  let lastRow = 0, lastColumn = 0;
  for (const block of sheet.data || []) {
    const top = block.startRow || 0, left = block.startColumn || 0;
    (block.rowMetadata || []).forEach((row, i) => { metadata[top + i] = row; });
    (block.rowData || []).forEach((row, i) => {
      (row.values || []).forEach((cell, j) => {
        if (!cell?.effectiveValue && !cell?.userEnteredValue) return;
        if (!cells[top + i]) cells[top + i] = [];
        cells[top + i][left + j] = cell;
        lastRow = Math.max(lastRow, top + i + 1);
        lastColumn = Math.max(lastColumn, left + j + 1);
      });
    });
  }
  return { cells, metadata, lastRow, lastColumn };
}

// Adapt one spreadsheets.get response to the small read-only subset of
// SpreadsheetApp used by castleRead and the write validators in Code.gs.
function castleBookFromSheets(data) {
  const timezone = data?.properties?.timeZone;
  if (!timezone || !Array.isArray(data.sheets) || !data.sheets.length) throw new Error('Missing Google Sheets grid response.');
  const sheets = data.sheets.map(sheet => {
    const { title, sheetId, gridProperties } = sheet.properties || {};
    if (!title || !Number.isInteger(sheetId)) throw new Error('Missing sheet identity.');
    let grid;
    function contents() {
      if (!gridProperties?.rowCount || !gridProperties.columnCount) throw new Error('Missing grid dimensions for ' + title + '.');
      if (!grid) grid = castleSheetGrid(sheet);
      return grid;
    }
    function getRange(row, column, height = 1, width = 1) {
      if (row === 'A2') return getRange(2, 1);
      const { cells } = contents();
      const read = mapper => Array.from({ length: height }, (_, i) =>
        Array.from({ length: width }, (_, j) => mapper(cells[row - 1 + i]?.[column - 1 + j])));
      const display = cell => cell?.formattedValue ?? String(castleSheetCellValue(cell, timezone));
      return {
        getValues: () => read(cell => castleSheetCellValue(cell, timezone)),
        getFormulas: () => read(cell => cell?.userEnteredValue?.formulaValue || ''),
        getDisplayValues: () => read(display),
        getDisplayValue: () => display(cells[row - 1]?.[column - 1])
      };
    }
    return {
      getName: () => title, getSheetId: () => sheetId,
      getMaxRows: () => gridProperties.rowCount, getMaxColumns: () => gridProperties.columnCount,
      getLastRow: () => contents().lastRow, getLastColumn: () => contents().lastColumn,
      getRange, getRowMetadata: index => contents().metadata[index] || {},
      hasBasicFilter: !!sheet.basicFilter
    };
  });
  return {
    getSpreadsheetTimeZone: () => timezone,
    getSheets: () => sheets,
    getSheetByName: name => sheets.find(sheet => sheet.getName() === name) || null
  };
}

// Optional scheduled A2 maintenance. Record the bound script's intended changes,
// then send only changed visibility runs and their corresponding block borders.
function castleFilterRequests(book) {
  const requests = [];
  for (const sheet of book.getSheets()) {
    if (!castleIsMonthlyFilterSheet(sheet) || sheet.getLastRow() < 3 || sheet.getLastColumn() < 3) continue;
    const top = sheet.getRange(1, 1, 2, 2).getDisplayValues();
    if (top.some(row => castleText(row[0]) === 'account manager' && castleText(row[1]) === 'property name')) continue;
    const sheetId = sheet.getSheetId(), visibility = new Map(), borders = [];
    const mark = hidden => (row, count) => {
      for (let i = row - 1; i < row - 1 + count; i++) visibility.set(i, hidden);
    };
    let clear = false;
    filterAccountManagers({
      ...sheet, showRows: mark(false), hideRows: mark(true),
      getFilter: () => sheet.hasBasicFilter ? { remove: () => { clear = true; } } : null,
      getRange(row, column, count, width) {
        return {
          ...sheet.getRange(row, column, count, width),
          setBorder() {
            const edge = { style: 'SOLID', color: { red: 0, green: 0, blue: 0 } };
            const range = { sheetId, startRowIndex: row - 1, endRowIndex: row - 1 + count,
              startColumnIndex: column - 1, endColumnIndex: column - 1 + width };
            borders.push({ updateBorders: { range, top: edge, bottom: edge, left: edge, right: edge } });
          }
        };
      }
    });
    const changes = [];
    let previous, filtered = false;
    for (const [index, hidden] of visibility) {
      const actual = sheet.getRowMetadata(index);
      if (actual.hiddenByFilter) filtered = true;
      if (!!actual.hiddenByUser === hidden) continue;
      if (previous?.range.endIndex === index && previous.properties.hiddenByUser === hidden) {
        previous.range.endIndex++;
      } else {
        previous = {
          range: { sheetId, dimension: 'ROWS', startIndex: index, endIndex: index + 1 },
          properties: { hiddenByUser: hidden }, fields: 'hiddenByUser'
        };
        changes.push({ updateDimensionProperties: previous });
      }
    }
    if (!changes.length && !(clear && filtered)) continue;
    if (clear) requests.push({ clearBasicFilter: { sheetId } });
    requests.push(...changes, ...borders);
  }
  return requests;
}
