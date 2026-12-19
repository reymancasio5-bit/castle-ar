import test, {after, afterEach, before} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {createServer} from 'vite';
import {sampleSnapshot} from '../src/sample.ts';

let server:any, Assistant:any, ProgressPanel:any, tree:any;
const text = (node:any):string => typeof node === 'string' ? node : node.children?.map(text).join('') ?? '';
const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
before(async () => {
  server = await createServer({cacheDir:'node_modules/.vite-floating-tests', optimizeDeps:{noDiscovery:true},
    server:{middlewareMode:true, watch:null, hmr:false}, appType:'custom'});
  ({default:Assistant} = await server.ssrLoadModule('/src/CastleAssistant.tsx'));
  ({ProgressPanel} = await server.ssrLoadModule('/src/UploadProgress.tsx'));
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true, document:new EventTarget(), window:{setTimeout, clearTimeout}});
});
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  tree = undefined;
});
after(async () => {
  await server.close();
  Object.assign(globalThis, {window:originalWindow, document:originalDocument});
  delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
});

test('the assistant identifies the active month as the user changes reports', async () => {
  const snapshot = {...sampleSnapshot, months:[
    {...sampleSnapshot.months[0], id:'a', label:'April 2026'},
    {...sampleSnapshot.months[0], id:'b', label:'May 2026'}
  ]};
  const view = (monthId:string) => React.createElement(Assistant, {snapshot, monthId});
  await act(async () => {tree = TestRenderer.create(view('a'));});
  const header = () => text(tree.root.findByType('header'));
  assert.match(header(), /April 2026/);
  await act(async () => tree.update(view('b')));
  assert.match(header(), /May 2026/);
  assert.doesNotMatch(header(), /April 2026/);
});

test('assistant suggestions fill a draft without submitting or replacing the user’s own question', async () => {
  let requests = 0;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(Assistant, {
      snapshot:sampleSnapshot, monthId:'0', ask:async () => {requests++; return {text:'Answer'};}
    }));
  });
  await act(async () => tree.root.findByProps({'aria-haspopup':'dialog'}).props.onClick());
  const shortcuts = () => tree.root.findAllByType('button').filter((b:any) => /summary|summarize|report/i.test(text(b)));
  const question = () => tree.root.findByType('textarea').props;
  assert.ok(shortcuts().length > 0, 'An empty chat should offer a starter question');
  await act(async () => shortcuts()[0].props.onClick());
  assert.match(question().value, /summary|summarize|report/i);
  assert.equal(requests, 0);
  await act(async () => question().onChange({target:{value:'My own question'}}));
  assert.equal(shortcuts().filter((button:any) => !button.props.disabled).length, 0);
  assert.equal(question().value, 'My own question');
});

test('minimizing the assistant removes its controls from keyboard navigation and keeps the draft', async () => {
  await act(async () => {
    tree = TestRenderer.create(React.createElement(Assistant, {snapshot:sampleSnapshot, monthId:'0'}));
  });
  const toggle = () => act(async () => tree.root.findByProps({'aria-haspopup':'dialog'}).props.onClick());
  const dialog = () => tree.root.findByType('dialog');
  await toggle();
  await act(async () => tree.root.findByType('textarea').props.onChange({target:{value:'Keep this'}}));
  await toggle();
  assert.equal(dialog().props.inert, true);
  await toggle();
  assert.ok(!dialog().props.inert);
  assert.equal(tree.root.findByType('textarea').props.value, 'Keep this');
});

test('a dismissed panel becomes inert while fading out and a new draft can be restored immediately', async () => {
  const resumed:string[] = [];
  const view = (id?:string) => React.createElement(ProgressPanel, {operations:[],
    drafts:id ? [{id, title:id, busy:false, open:() => resumed.push(id)}] : []});
  await act(async () => {tree = TestRenderer.create(view('First'));});
  await act(async () => tree.update(view()));
  assert.equal(tree.root.findAllByType('aside')[0]?.props.inert, true);
  await act(async () => tree.update(view('Second')));
  assert.ok(!tree.root.findByType('aside').props.inert);
  await act(async () => tree.root.findByType('button').props.onClick());
  assert.deepEqual(resumed, ['Second']);
});
