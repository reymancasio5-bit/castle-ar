import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { assistantSource } from '../n8n/assistant-source.mjs';

const gs = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');
const source = assistantSource(gs);
const script = new vm.Script(source);
// The exported engine provides this shared financial rule outside the assistant wrapper.
const castleAirbnbReturnCents = vm.runInNewContext(gs + '\ncastleAirbnbReturnCents;');
const question = { monthId: 'm', message: 'Review November payments', history: [] };
const call = (name: string, args: unknown) => ({
  output: [{ type: 'function_call', name, call_id: 'c1', arguments: JSON.stringify(args) }]
});
const answer = { status: 'completed', output: [{ type: 'message', content: [{ text: 'Reviewed.' }] }] };

function assistant() {
  const snapshot = {
    revision: 'revision', months: [{ id: 'm', label: 'November', properties: [
      { id: 'p1', name: 'North', manager: 'Team', totalCents: 4000,
        payments: [{ id: 'pay1', type: 'Owner', amountCents: 3500, bankCents: 3500, bundleCents: 5000 }] },
      { id: 'p2', name: 'South', manager: 'Team', totalCents: 2000,
        payments: [{ id: 'pay2', type: 'Owner', amountCents: 1500, bankCents: 1500, bundleCents: 5000 }] }
    ] }]
  };
  const validations: unknown[] = [];
  const ctx = vm.createContext({
    castleAirbnbReturnCents,
    castleRead: () => ({ snapshot }),
    castleBuildRequests: (changes: unknown) => { validations.push(structuredClone(changes)); return []; }
  });
  script.runInContext(ctx);
  const step = (body: object, responses: object[] = [], model?: string) =>
    structuredClone(ctx.castleAssistantStep(body, responses, model));
  return { step, validations, snapshot };
}

test('n8n assistant builds without Apps Script services, refuses drift and handles free replies locally', () => {
  assert.doesNotMatch(source, /UrlFetchApp|PropertiesService|CacheService|Authorization|OPENAI_API_KEY/);
  assert.throws(() => assistantSource(gs.replace('UrlFetchApp.fetch(\'https://api.openai.com/v1/responses\'', 'otherFetch(\'url\'')), /service calls changed/);
  const { step } = assistant();
  assert.equal(step({ ...question, message: 'Prepare a report' }).reply.assistant.chooseReportFormat, true);
  assert.match(step({ ...question, message: 'Write a poem' }).reply.assistant.text, /Castle/);
  assert.equal(step({ ...question, task: 'invalid' }).reply.ok, false);
});

test('n8n assistant replays only completed rounds and counts split owner allocations once', () => {
  const { step } = assistant();
  const first = step({ ...question, model: 'client_override' }, [], 'configured_model');
  assert.equal(first.aiRequest.model, 'configured_model');
  assert.equal(first.aiRequest.store, false);
  assert.equal(first.aiRequest.headers, undefined);
  assert.match(first.progress, /Analyzing/);
  const query = call('query_records', { monthId: 'm', search: '', offset: 0, scope: 'payments' });
  const second = step(question, [query]);
  const tool = second.aiRequest.input.at(-1);
  assert.equal(tool.call_id, 'c1');
  const { summary, records } = JSON.parse(tool.output);
  assert.equal(summary.receivedCents, 5000);
  assert.equal(summary.bankCents, 5000);
  assert.equal(summary.outstandingCents, 1000);
  assert.deepEqual(records.filter((r: any) => r.payment).map((r: any) => r.payment.bundleCents), [5000, 5000]);
  assert.match(second.progress, /Reviewing/);
  assert.equal(step(question, [query, answer]).reply.assistant.text, 'Reviewed.');
  assert.match(step(question, [query, query, query]).reply.assistant.text, /limit/);
});

test('n8n reports the Airbnb return as paid to the landlord after a query', () => {
  const {step,snapshot} = assistant();
  const property = snapshot.months[0].properties[0];
  property.totalCents = 6603;
  Object.assign(property.payments[0],{type:'Airbnb',amountCents:7012,bankCents:7012,bundleCents:7012});
  const query = call('query_records', {monthId:'m',search:'North',offset:0,scope:'properties'});
  const {summary} = JSON.parse(step(question,[query]).aiRequest.input.at(-1).output);
  assert.equal(summary.receivedCents,7012);
  assert.equal(summary.netReceivedCents,6603);
  assert.equal(summary.payToLandlordCents,409);
  assert.equal(summary.overpaidCents,0);
});

test('n8n proposals require normal validation and cannot set system verification', () => {
  const { step, validations } = assistant();
  const propose = (changes: unknown) => call('propose_changes', { changesJson: JSON.stringify(changes) });
  const blocked = propose([{ kind: 'updatePayment', paymentId: 'pay1', fields: { verifiedBySystem: true } }]);
  assert.match(step(question, [blocked]).aiRequest.input.at(-1).output, /verification/);
  assert.equal(validations.length, 0);
  const changes = [{ kind: 'setTotal', propertyId: 'p1', amountCents: 6000 }];
  const result = step(question, [propose(changes), answer]);
  assert.deepEqual(validations, [changes]);
  assert.deepEqual(result.reply.assistant.proposal, { revision: 'revision', changes });
});

test('n8n bank mapping uses only the constrained tool and validates its coordinates', () => {
  const { step, validations } = assistant();
  const bankSample = { source: 'statement.csv', sheet: 'Checking', totalRows: 2,
    rows: [['Date', 'Memo', 'Amount'], ['2026-11-01', 'Deposit', '50.00']] };
  const body = { ...question, task: 'bankMapping', bankSample };
  const mapping = { headerRow: 0, date: 0, description: 1, amount: 2, account: null,
    description2: null, debit: null, reference: null, status: null };
  const { aiRequest } = step(body);
  assert.deepEqual(aiRequest.tools.map((tool: any) => tool.name), ['map_bank_columns']);
  assert.equal(aiRequest.tool_choice.name, 'map_bank_columns');
  assert.deepEqual(step(body, [call('map_bank_columns', mapping)]).reply.assistant.bankMapping, mapping);
  assert.equal(step(body, [call('map_bank_columns', { ...mapping, amount: 42 })]).reply.ok, false);
  assert.equal(step(body, [call('propose_changes', {})]).reply.ok, false);
  assert.equal(validations.length, 0);
});

test('n8n handles report files, original bank documents, and redacted provider failures', () => {
  const { step } = assistant();
  const attachment = { kind: 'document', id: 'file', name: 'statement.pdf', text: 'Deposit 50.00' };
  const body = { ...question, attachment };
  assert.match(step(body).progress, /attachment/);
  const action = call('prepare_import', { kind: 'bank', attachmentId: attachment.id });
  assert.deepEqual(step(body, [action]).reply.assistant.importAction, { kind: 'bank', monthId: 'm', attachmentId: 'file' });
  const report = { title: 'November', markdown: '# Payments' };
  const result = step({ ...question, reportFormat: 'pdf' }, [call('create_report', report)]);
  assert.deepEqual(result.reply.assistant.report, { ...report, format: 'pdf' });
  for (const response of [{ error: { message: 'private diagnostic' } }, { status: 'failed', output: [] }, {}]) {
    const failure = step(question, [response]);
    assert.equal(failure.reply.ok, false);
    assert.doesNotMatch(JSON.stringify(failure), /private diagnostic/);
  }
});
