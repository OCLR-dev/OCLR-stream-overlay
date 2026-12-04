import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, compileScript } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as Vue from 'vue';
import { MatchChatHistory } from '../server/session/chat-history.js';
import { presentMatchChat } from '../ui/matchChat.ts';

// Compile the real component and render with Vue's host-independent renderer.
// No browser/DOM shim or separate implementation of the chat list is needed.
const source = readFileSync(new URL('../ui/components/ChatBox.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const compiled = ts.transpileModule(compileScript(descriptor, { id: 'chat-test', inlineTemplate: true }).content, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
}).outputText.replace(/import\s*\{([^}]+)\}\s*from\s*["']vue["'];?/g,
  (_, names) => `const {${names.replace(/\bas\b/g, ':')}} = Vue;`)
  .replace(/import\s*\{\s*overlayKey\s*\}\s*from\s*["']\.\.\/useOverlay["'];?/, '')
  .replace('export default', 'return');
const overlayKey = Symbol('chat-test');
const ChatBox = new Function('Vue', 'overlayKey', compiled)(Vue, overlayKey);

type HostNode = { tag: string; text: string; props: Record<string, unknown>; children: HostNode[]; parent: HostNode | null };
const node = (tag: string, text = ''): HostNode => ({ tag, text, props: {}, children: [], parent: null });
function detach(child: HostNode) {
  if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
  child.parent = null;
}
const renderer = Vue.createRenderer<HostNode, HostNode>({
  createElement: tag => node(tag), createText: text => node('#text', text), createComment: text => node('#comment', text),
  setText: (element, text) => { element.text = text; },
  setElementText: (element, text) => {
    for (const child of element.children) child.parent = null;
    element.children = []; element.text = text;
  },
  patchProp: (element, key, _previous, value) => { element.props[key] = value; },
  insert(child, parent, anchor = null) {
    detach(child);
    parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, child);
    child.parent = parent;
  },
  remove: detach,
  parentNode: child => child.parent,
  nextSibling: child => child.parent?.children[child.parent.children.indexOf(child) + 1] ?? null
});
function mount(t, source: 'match' | 'stream' = 'match', shared = true) {
  const root = node('root');
  const view = Vue.shallowRef({ shared, chat: presentMatchChat([], [], 8), sourceStatus: 'live', connection: 'synced' });
  const app = renderer.createApp({
    setup() {
      Vue.provide(overlayKey, { view });
      return () => Vue.h(ChatBox, { source, compact: true });
    }
  });
  app.config.warnHandler = message => assert.fail(message);
  app.mount(root); t.after(() => app.unmount());
  const visit = (element: HostNode): HostNode[] => [element, ...element.children.flatMap(visit)];
  return {
    view,
    rows: () => visit(root).filter(element => element.props.class === 'match-chat-line'),
    empty: () => visit(root).filter(element => element.props.class === 'chat-empty'),
    async publish(lines, status = 'live', connection = 'synced') {
      view.value = { ...view.value, chat: presentMatchChat(lines, [], 8), sourceStatus: status, connection };
      await Vue.nextTick();
    }
  };
}
const content = (element: HostNode): string => element.text + element.children.map(content).join('');

test('real ChatBox retains the surviving duplicate DOM row and immediately removes the evicted row', async t => {
  const chat = mount(t), history = new MatchChatHistory('match');
  const repeated = { name: 'Repeated', timestamp: '12:34:00', message: 'gg' };
  const initial = [repeated, ...Array.from({ length: 98 }, (_, i) => ({ name: 'User', message: `Other ${i}` })), { ...repeated }];
  history.observe({ tourney: { chat: initial } });
  await chat.publish(history.value.lines);
  const before = chat.rows();
  assert.equal(before.length, 100);
  history.observe({ tourney: { chat: [...initial.slice(1), { ...repeated }] } });
  await chat.publish(history.value.lines);
  const after = chat.rows();
  assert.equal(after.length, 100, 'no leaving placeholder may remain in the list');
  assert.equal(before[0]!.parent, null, 'the evicted duplicate is removed immediately');
  after.slice(0, 99).forEach((row, index) => assert.equal(row, before[index + 1], 'retained row identity'));
  assert.equal(after[98], before[99], 'the surviving duplicate is not replaced by the evicted DOM');
  assert.equal(content(after[99]!), content(before[99]!), 'the new message has identical sender, time and content');
  assert.ok(!before.includes(after[99]!), 'the new duplicate gets a fresh node, never an expired or surviving message node');
  assert.notEqual(after[98], after[99], 'identical adjacent messages have independent nodes');
  assert.ok(after.every(row => !row.props.style), 'no FLIP transforms are written onto chat rows');
  await chat.publish(JSON.parse(JSON.stringify(history.value.lines)), 'invalid-data', 'disconnected');
  chat.rows().forEach((row, index) => assert.equal(row, after[index], 'JSON/disconnect preserves row identity'));
  await chat.publish(history.value.lines);
  chat.rows().forEach((row, index) => assert.equal(row, after[index], 'reconnect preserves row identity'));
});

test('real ChatBox gives legacy duplicates independent nodes and destroys unidentified rows instead of recycling them', async t => {
  const chat = mount(t), repeated = { name: 'Repeated', message: 'gg' };
  const mixed = [repeated, repeated, { ...repeated, id: 'cached-uuid' }];
  await chat.publish(mixed);
  const before = chat.rows();
  assert.equal(before.length, 3);
  assert.equal(new Set(before).size, 3, 'even repeated references get independent nodes');
  await chat.publish(mixed);
  const refreshed = chat.rows();
  assert.equal(refreshed[2], before[2], 'an identified message retains its own node');
  for (const old of before.slice(0, 2)) {
    assert.equal(old.parent, null, 'unidentified old snapshot rows are destroyed immediately');
    assert.ok(!refreshed.includes(old), 'legacy nodes are not recycled for another snapshot');
  }
  await chat.publish([repeated, { name: '<script>', message: '<img onerror=alert(1)>' }]);
  assert.equal(chat.rows().length, 2);
  assert.ok(refreshed.every(old => old.parent === null), 'removed IDs and unidentified rows are all detached');
  assert.match(content(chat.rows()[1]!), /<script> <img onerror=alert\(1\)>/);
  assert.equal(chat.rows()[1]!.children.at(-1)!.children.some(child => child.tag === 'img'), false);
  const remaining = chat.rows();
  await chat.publish([]);
  assert.ok(remaining.every(old => old.parent === null), 'clearing history destroys every remaining row');
  assert.equal(chat.rows().length, 0);
  assert.equal(chat.empty().length, 1);
});

test('real ChatBox replaces reset history without delayed rows and leaves Stream Chat empty', async t => {
  const chat = mount(t);
  await chat.publish([{ id: 'old', name: 'Referee', message: 'gg' }]);
  const old = chat.rows()[0]!;
  await chat.publish([]);
  assert.equal(old.parent, null);
  await chat.publish([{ id: 'new', name: 'Referee', message: 'gg' }]);
  assert.notEqual(chat.rows()[0], old);
  const stream = mount(t, 'stream');
  await stream.publish([{ id: 'new', name: 'Referee', message: 'gg' }]);
  assert.equal(stream.rows().length, 0);
  assert.equal(stream.empty().length, 0);
});
