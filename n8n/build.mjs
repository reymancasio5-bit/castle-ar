import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';
import { assistantSource } from './assistant-source.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const gs = read('../apps-script/Code.gs');
// Bundle SHA-256 during export so self-hosted n8n can use its default
// module restrictions. Revisions, record IDs and save receipts must be
// byte-compatible with the original UTF-8 SHA-256 hashes.
async function bundledHash() {
  const bundle = await rolldown({
    input: fileURLToPath(new URL('lib/hash.js', import.meta.url)), platform: 'browser'
  });
  try {
    const { output } = await bundle.generate({
      format: 'iife', name: 'castleHash', exports: 'default', minify: true
    });
    const license = read('../node_modules/@noble/hashes/LICENSE');
    return '/* @noble/hashes\n' + license + '*/\n' + output[0].code;
  } finally { await bundle.close(); }
}
const hashSource = await bundledHash();
const spreadsheetId = gs.match(/var CASTLE_SPREADSHEET_ID = '([\w-]+)'/)[1];

// Reuse the same pure business rules and request builders for both deployments.
// Do not ship the Apps Script transports, triggers, locks, caches or credentials.
function section(first, last) {
  const start = gs.indexOf(first);
  const end = last ? gs.indexOf(last, start) : gs.length;
  if (start < 0 || end < 0) throw new Error('Missing shared section ' + first);
  return gs.slice(start, end);
}
function rules(maintenance = false) {
  const source = [
    section('var CASTLE_MAX_CENTS', '// A2 filters'),
    maintenance ? section('const SELECTOR_CELL', 'function onEdit(') +
      section('function filterAccountManagers(', '// Run once after installing') : '',
    section('function castleRead()', '// Run these from the bound'),
    section('function castleValidateFollowUp(', 'function castleRecord('),
    section('function castleText(', 'function castleOutput('),
    section('function castleValidateBankDetails(', 'function castleConfigureAssistant('),
    section('// One append-only row per allocation'),
    maintenance ? '' : assistantSource(gs)
  ].join('\n')
    .replaceAll('SpreadsheetApp.openById(CASTLE_SPREADSHEET_ID)', 'workbook')
    .replaceAll('Utilities.formatDate(', 'castleSheetDateText(')
    .replace('sheet=sheet||SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();', '')
    .replace('SpreadsheetApp.BorderStyle.SOLID', "'SOLID'");
  if (/SpreadsheetApp\.|Utilities\.|LockService|CacheService|PropertiesService|UrlFetchApp|Sheets\.Spreadsheets/.test(source)) {
    throw new Error('An Apps Script service dependency was added to the shared rules.');
  }
  return [
    hashSource,
    "const CASTLE_SPREADSHEET_ID = $('Castle Settings').first(0, 0).json.spreadsheetId;",
    'let workbook;',
    read('lib/sheets.js'), source
  ].join('\n');
}

const sheetsUrl = "={{ 'https://sheets.googleapis.com/v4/spreadsheets/' + $('Castle Settings').first(0, 0).json.spreadsheetId";
function sheetsRead(maintenance) {
  const metadata = maintenance ? 'basicFilter(range),' : '';
  const rows = maintenance ? 'rowMetadata(hiddenByUser,hiddenByFilter),' : '';
  const fields = 'spreadsheetId,properties(timeZone),sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)),' +
    metadata + 'data(startRow,startColumn,' + rows +
    'rowData(values(effectiveValue,userEnteredValue/formulaValue,effectiveFormat/numberFormat/type' +
    (maintenance ? ',formattedValue' : '') + '))))';
  return { url: sheetsUrl + ' }}', sendQuery: true, queryParameters: { parameters: [{name: 'fields', value: fields}] } };
}
function id(name) {
  const digest = createHash('sha256').update('castle-' + name).digest('hex');
  return [digest.slice(0,8), digest.slice(8,12), '4'+digest.slice(13,16), '8'+digest.slice(17,20), digest.slice(20,32)].join('-');
}

function workflow(maintenance) {
  const name = maintenance ? 'Castle AR - Sheet Maintenance' : 'Castle Monthly AR';
  const nodes = [], connections = {};
  function node(label, type, typeVersion, position, parameters, extra = {}) {
    nodes.push({ id: id(name + label), name: label, type: 'n8n-nodes-base.' + type, typeVersion, position, parameters, ...extra });
  }
  function code(label, position, jsCode) {
    node(label, 'code', 2, position, { mode: 'runOnceForAllItems', jsCode });
  }
  function http(label, position, props, auth = 'googleSheetsOAuth2Api') {
    node(label, 'httpRequest', 4.2, position, {
      authentication: 'predefinedCredentialType', nodeCredentialType: auth,
      ...props, options: { timeout: 55000, response: { response: { neverError: !maintenance, responseFormat: 'json' } }, ...props.options }
    }, maintenance ? {} : { onError: 'continueRegularOutput' });
  }
  function connect(from, ...outputs) {
    connections[from] = { main: outputs.map(node => [{node, type: 'main', index: 0}]) };
  }
  const batch = { method: 'POST', url: sheetsUrl + " + ':batchUpdate' }}",
    sendBody: true, specifyBody: 'json', jsonBody: '={{ $json.batch }}' };
  if (maintenance) {
    node('Check A2 Selectors', 'scheduleTrigger', 1.2, [0,0], {rule: {interval: [{field: 'minutes', minutesInterval: 5}]}});
    node('Format Monthly Sheets', 'manualTrigger', 1, [0,220], {});
    code('Castle Settings', [260,100],
      "// Set month to '2026-10' for October only, or leave blank for every financial tab.\n" +
      "return [{json: {spreadsheetId: '" + spreadsheetId + "', month: '', format: $prevNode.name === 'Format Monthly Sheets'}}];");
    http('Read Workbook', [500,100], sheetsRead(true));
    const formatter = section('var current=castleRead(), requests=[], count=0;', 'Sheets.Spreadsheets.batchUpdate(');
    code('Plan Maintenance', [740,100], [
      rules(true),
      'const data = $input.first().json;',
      "if (data.spreadsheetId !== CASTLE_SPREADSHEET_ID) throw new Error('Wrong workbook.');",
      "const settings = $('Castle Settings').first(0, 0).json;",
      'workbook = castleBookFromSheets(data);',
      'function formatRequests(monthKey) {', formatter, 'return requests; }',
      'const batch = { requests: settings.format ? formatRequests(settings.month) : castleFilterRequests(workbook) };',
      'return batch.requests.length ? [{json:{batch}}] : [];'
    ].join('\n'));
    http('Apply Maintenance', [980,100], batch);
    connect('Check A2 Selectors', 'Castle Settings');
    connect('Format Monthly Sheets', 'Castle Settings');
    connect('Castle Settings', 'Read Workbook');
    connect('Read Workbook', 'Plan Maintenance');
    connect('Plan Maintenance', 'Apply Maintenance');
  } else {
    node('Castle Webhook', 'webhook', 2.1, [-540,0], {
      httpMethod: 'POST', path: 'castle-monthly-ar', responseMode: 'responseNode', options: {allowedOrigins: '*'}
    }, { webhookId: id(name + '-webhook') });
    code('Castle Settings', [-300,0], [
      hashSource, read('lib/settings.js').replace('__CASTLE_SHEET_ID__', spreadsheetId)
    ].join('\n'));
    node('Route', 'switch', 3.2, [0,0], {
      mode: 'expression', numberOutputs: 5, output: "={{ ['read','write','ask','respond','statements'].indexOf($json.route) }}"
    });
    http('Read Workbook', [300,-280], sheetsRead(false));
    code('Castle Engine', [900,-280], [rules(), read('lib/journal.js'), read('lib/engine.js')].join('\n'));
    http('Commit Batch', [300,-40], batch);
    code('Check Commit', [600,-40], read('lib/check-commit.js'));
    http('Ask OpenAI', [300,190], { method: 'POST', url: 'https://api.openai.com/v1/responses',
      sendBody: true, specifyBody: 'json', jsonBody: '={{ $json.aiRequest }}' }, 'openAiApi');
    code('Collect Replies', [900,190],
      "const responses = Array.from({length: $runIndex + 1}, (_, index) => $('Ask OpenAI').first(0, index).json);\n" +
      'return [{json: {responses}}];');
    http('Read Monthly Statements', [300,650], {
      method: 'GET', url: '={{ $json.statementUrl }}',
      options: {
        redirect: { redirect: { followRedirects: false } },
        response: { response: { neverError: true, responseFormat: 'json', fullResponse: true } },
        pagination: { pagination: {
          paginationMode: 'responseContainsNextURL',
          nextURL: "={{ $('Castle Settings').first(0, 0).json.statementUrl + ($response?.body?.offset ? '&offset=' + encodeURIComponent($response.body.offset) : '') }}",
          paginationCompleteWhen: 'other',
          completeExpression: '={{ $response.statusCode !== 200 || !$response.body?.offset }}',
          requestInterval: 250, limitPagesFetched: true, maxRequests: 100
        } }
      }
    }, 'airtableTokenApi');
    code('Prepare Monthly Statements', [900,650], read('lib/monthly-statements.js'));
    node('Reply To App', 'respondToWebhook', 1.4, [300,430], {
      respondWith: 'json', responseBody: '={{ $json.reply }}',
      options: {responseHeaders: {entries: [{name: 'Cache-Control', value: 'no-store'}]}}
    });
    connect('Castle Webhook', 'Castle Settings');
    connect('Castle Settings', 'Route');
    connect('Route', 'Read Workbook', 'Commit Batch', 'Ask OpenAI', 'Reply To App', 'Read Monthly Statements');
    connect('Read Monthly Statements', 'Prepare Monthly Statements');
    connect('Prepare Monthly Statements', 'Reply To App');
    connect('Read Workbook', 'Castle Engine');
    connect('Castle Engine', 'Route');
    connect('Commit Batch', 'Check Commit');
    connect('Check Commit', 'Route');
    connect('Ask OpenAI', 'Collect Replies');
    connect('Collect Replies', 'Castle Engine');
  }
  return { name, active: false, nodes, connections, settings: {
    executionOrder: 'v1', saveDataSuccessExecution: 'none', saveDataErrorExecution: 'none',
    saveManualExecutions: false, saveExecutionProgress: false
  } };
}

export const workflows = () => ({
  'castle-monthly-ar.json': workflow(false),
  'castle-sheet-maintenance.json': workflow(true)
});
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [file, value] of Object.entries(workflows())) {
    writeFileSync(new URL(file, import.meta.url), JSON.stringify(value, null, 2) + '\n');
  }
}
