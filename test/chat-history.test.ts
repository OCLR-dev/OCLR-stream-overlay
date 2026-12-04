import test from 'node:test';
import assert from 'node:assert/strict';
import { MatchChatHistory } from '../server/session/chat-history.js';
import { SessionStore } from '../server/session/store.js';
import { normalizeRoomChat, normalizeTosuV2 } from '../src/tosu.js';
import { liveRoomChat, liveTeamScores } from '../ui/liveScores.ts';
import { presentMatchChat } from '../ui/matchChat.ts';
import type { Envelope } from '../ui/session';

const line = (id: number) => ({ name: 'Referee', message: `Message ${id}`, timestamp: `12:34:${id}` });
function frame(ids: number[] | null = [1, 2], teams = ['Red', 'Blue']) {
  return normalizeTosuV2({ state: { number: 22, name: 'Tourney' }, beatmap: {}, tourney: {
    ipcState: 3, team: { left: teams[0], right: teams[1] }, totalScore: { left: 1, right: 2 },
    ...(ids === null ? {} : { chat: ids.map(line) }), clients: [],
  } });
}
const messages = (history: MatchChatHistory) => history.value.lines.map((x: { message?: string }) => x.message);

test('chat normalization distinguishes missing telemetry and strips malformed items/fields', () => {
  for (const value of [undefined, null, {}, 'chat', 42]) assert.equal(normalizeRoomChat(value), null);
  assert.deepEqual(normalizeRoomChat([]), []);
  const input = [null, 1, [], {}, { name: 42, message: 'safe', team: 42, timestamp: {}, id: 'spoofed-id' }, line(1)];
  assert.deepEqual(normalizeRoomChat(input), [{ message: 'safe' }, line(1)]);
  const normalized = normalizeTosuV2({ state: {}, beatmap: {}, tourney: { chat: input } });
  assert.doesNotThrow(() => presentMatchChat(normalized.tourney!.chat!, [], 8));
});

test('history survives missing, empty and interrupted telemetry, recovery is a silent baseline', () => {
  const history = new MatchChatHistory('match');
  history.observe(frame());
  const initial = structuredClone(history.value);
  for (const value of [frame(null), frame([]), { tourney: null }]) {
    assert.deepEqual(history.observe(value), initial);
  }
  history.interrupt();
  history.observe(frame([1, 2, 3]));
  assert.deepEqual(messages(history), [1, 2, 3].map(id => line(id).message));
  assert.ok(history.value.generation > initial.generation);
  const generation = history.value.generation;
  history.observe(frame([1, 2, 3, 4]));
  assert.equal(history.value.generation, generation, 'continuous observations retain the history generation');
});

test('same-content snapshots, shorter histories and rolling windows never duplicate or rewind lines', () => {
  const history = new MatchChatHistory('match');
  history.observe(frame([1, 2, 3]));
  const value = history.value;
  history.observe(frame([1, 2, 3]));
  history.observe(frame([1, 2]));
  assert.equal(history.value, value);
  history.observe(frame([2, 3, 4]));
  assert.deepEqual(messages(history), [1, 2, 3, 4].map(id => line(id).message));
  history.observe(frame(Array.from({ length: 100 }, (_, i) => i + 1)));
  assert.equal(history.value.lines.length, 100);
  history.observe(frame(Array.from({ length: 100 }, (_, i) => i + 2)));
  assert.equal(history.value.lines.length, 100);
  assert.equal(messages(history)[0], 'Message 2');
  assert.equal(messages(history).at(-1), 'Message 101');
});

test('positive room identity changes reset history but blank room names do not', () => {
  const history = new MatchChatHistory('match');
  history.observe(frame());
  history.observe(frame(null, ['', '']));
  assert.equal(history.value.lines.length, 2);
  const generation = history.value.generation;
  history.observe(frame([], ['Other', 'Room']));
  assert.deepEqual(history.value.lines, []);
  assert.ok(history.value.generation > generation);
  history.observe(frame([9], ['Other', 'Room']));
  assert.deepEqual(messages(history), ['Message 9']);
});

test('new match fences retained source history, including rolling windows and delayed shorter frames', () => {
  const history = new MatchChatHistory('old');
  history.observe(frame([1, 2, 3]));
  history.reset('new');
  assert.equal(history.value.sessionId, 'new');
  history.observe(frame([1, 2, 3]));
  history.observe(frame([1, 2]));
  assert.deepEqual(history.value.lines, []);
  history.observe(frame([1, 2, 3, 4]));
  history.observe(frame([2, 3, 4, 5]));
  history.observe(frame([3, 4, 5, 6]));
  assert.deepEqual(messages(history), [4, 5, 6].map(id => line(id).message));
  history.observe(frame([99], ['New', 'Room']));
  assert.deepEqual(messages(history), [], 'new room does not bypass the explicit match fence');
  history.observe(frame([99, 100], ['New', 'Room']));
  assert.deepEqual(messages(history), ['Message 100']);
});

test('a pre-reset source rollback does not reclassify an already-seen old message as new', () => {
  const history = new MatchChatHistory('old');
  history.observe(frame([1, 2, 3]));
  history.observe(frame([1, 2]));
  history.reset('new');
  history.observe(frame([1, 2, 3]));
  assert.deepEqual(history.value.lines, []);
  history.observe(frame([1, 2, 3, 4]));
  assert.deepEqual(messages(history), ['Message 4']);
});

test('renamed teams with the old chat snapshot cannot bypass the new-match fence', () => {
  const history = new MatchChatHistory('old');
  history.observe(frame([1, 2, 3]));
  history.reset('new');
  history.observe(frame([1, 2, 3], ['OtherRed', 'OtherBlue']));
  assert.deepEqual(history.value.lines, []);
  history.observe(frame([1, 2, 3, 4], ['OtherRed', 'OtherBlue']));
  assert.deepEqual(messages(history), ['Message 4']);
});

test('disjoint source history is established silently instead of replayed as appended lines', () => {
  const history = new MatchChatHistory('match');
  history.observe(frame());
  const generation = history.value.generation;
  history.observe(frame([8, 9]));
  assert.deepEqual(messages(history), ['Message 8', 'Message 9']);
  assert.ok(history.value.generation > generation);
});

test('new-match fence rebases a disjoint source silently and never imports old history', () => {
  const history = new MatchChatHistory('old');
  history.observe(frame());
  history.reset('new');
  history.observe(frame([8, 9]));
  assert.deepEqual(history.value.lines, []);
  history.observe(frame([8, 9, 10]));
  assert.deepEqual(messages(history), ['Message 10']);
});

test('duplicate identical messages retain occurrence counts across normal appends', () => {
  const history = new MatchChatHistory('match');
  history.observe(frame([1, 1]));
  history.observe(frame([1, 1, 1]));
  assert.equal(history.value.lines.length, 3);
  history.observe(frame([1, 1, 1]));
  assert.equal(history.value.lines.length, 3);
});

test('a delayed duplicate-prefix subset is not appended again as a new tail', () => {
  const history = new MatchChatHistory('match');
  history.observe(frame([1, 2, 1]));
  const before = history.value;
  history.observe(frame([1, 2]));
  assert.equal(history.value, before);
  assert.deepEqual(messages(history), ['Message 1', 'Message 2', 'Message 1']);
});

test('a genuinely advancing short source window may repeat content from older cached history', () => {
  const history = new MatchChatHistory('match');
  history.observe(frame([1, 2, 3]));
  history.observe(frame([3, 1]));
  const before = history.value.lines;
  assert.deepEqual(messages(history), [1, 2, 3, 1].map(id => line(id).message));
  history.observe(frame([1, 2]));
  assert.deepEqual(messages(history), [1, 2, 3, 1, 2].map(id => line(id).message));
  before.forEach((item, index) => assert.equal(history.value.lines[index], item));
  assert.notEqual(history.value.lines[1].id, history.value.lines[4].id, 'a repeated new message gets a distinct ID');
  history.observe(frame([2, 4]));
  assert.deepEqual(messages(history), [1, 2, 3, 1, 2, 4].map(id => line(id).message));
});

test('duplicate messages have distinct stable IDs through append, refresh and rolling-window eviction', () => {
  for (const timestamp of ['12:34:00', undefined]) {
    const history = new MatchChatHistory('match');
    const repeated = { name: 'Repeated', message: 'gg', timestamp, id: 'untrusted-source-id' };
    const initial = [repeated, ...Array.from({ length: 98 }, (_, i) => line(i)), { ...repeated }];
    const observe = chat => history.observe({ tourney: { chat } });
    observe(initial);
    const before = history.value.lines;
    const ids = before.map(item => item.id);
    assert.equal(new Set(ids).size, 100);
    assert.ok(ids.every(id => typeof id === 'string' && id !== repeated.id));
    observe(structuredClone(initial));
    observe(initial.slice(0, 50));
    assert.equal(history.value.lines, before, 'refresh/shorter frames retain the committed rows');
    observe([...initial.slice(1), line(101)]);
    assert.deepEqual(history.value.lines.slice(0, 99).map(item => item.id), ids.slice(1));
    assert.equal(history.value.lines[98], before[99], 'the surviving duplicate keeps its identity');
    assert.ok(!ids.includes(history.value.lines[99].id), 'the new message has a new identity');
    assert.equal(new Set(history.value.lines.map(item => item.id)).size, 100);
  }
});

test('interruptions preserve IDs while reset fences, room changes and rebases allocate fresh identities', () => {
  const history = new MatchChatHistory('match');
  history.observe(frame([1, 2]));
  const initialIds = history.value.lines.map(item => item.id);
  history.interrupt();
  history.observe(frame(null));
  history.observe(frame([]));
  history.observe(frame([1, 2, 3]));
  assert.deepEqual(history.value.lines.slice(0, 2).map(item => item.id), initialIds);
  const seen = new Set(history.value.lines.map(item => item.id));
  const checkFresh = () => {
    assert.ok(history.value.lines.length);
    for (const item of history.value.lines) {
      assert.ok(item.id && !seen.has(item.id));
      seen.add(item.id);
    }
  };
  history.reset('next');
  history.observe(frame([1, 2, 3]));
  assert.deepEqual(history.value.lines, []);
  history.observe(frame([1, 2, 3, 4]));
  assert.deepEqual(messages(history), ['Message 4']);
  checkFresh();
  history.observe(frame([1, 2, 3, 4], ['Other', 'Room']));
  assert.deepEqual(history.value.lines, [], 'room changes do not bypass the reset fence');
  history.observe(frame([1, 2, 3, 4, 5], ['Other', 'Room']));
  checkFresh();
  const restarted = new MatchChatHistory('next');
  restarted.observe(frame([1, 2, 3, 4, 5]));
  assert.ok(restarted.value.lines.every(item => item.id && !seen.has(item.id)));
  restarted.observe(frame([8, 9]));
  assert.ok(restarted.value.lines.every(item => item.id && !seen.has(item.id)));
});

test('cached IDs survive JSON transport, projection and repeated store snapshots', async t => {
  const store = new SessionStore();
  t.after(() => store.close());
  await store.frame(frame([1, 1, 2]));
  const snapshot = store.snapshot() as Envelope;
  const ids = snapshot.live.chat!.lines.map(item => item.id);
  assert.equal(new Set(ids).size, 3);
  const wire = JSON.parse(JSON.stringify(snapshot)) as Envelope;
  assert.deepEqual(presentMatchChat(liveRoomChat(wire, 'synced'), [], 8).map(item => item.id), ids);
  assert.deepEqual(store.snapshot().live.chat.lines.map(item => item.id), ids);
  snapshot.live.chat!.lines[0]!.id = 'mutated';
  assert.deepEqual(store.snapshot().live.chat.lines.map(item => item.id), ids);
});

test('store publishes cached chat through invalid-data/SSE gaps without retaining live scores', async t => {
  const store = new SessionStore();
  t.after(() => store.close());
  await store.frame(frame());
  const initial = store.snapshot() as Envelope;
  assert.equal(liveRoomChat(initial, 'synced').length, 2);
  assert.equal(liveRoomChat(initial, 'disconnected').length, 2);
  assert.equal(liveTeamScores(initial, 'disconnected'), null);
  await store.sourceStatus('invalid-data');
  const failed = store.snapshot() as Envelope;
  assert.equal(failed.live.tosu.data, null);
  assert.equal(liveRoomChat(failed, 'synced').length, 2);
  assert.equal(liveTeamScores(failed, 'synced'), null);
  await store.frame(frame(null));
  await store.frame(frame([]));
  assert.equal(liveRoomChat(store.snapshot() as Envelope, 'synced').length, 2);
  await store.frame(frame([1, 2, 3]));
  const restored = store.snapshot() as Envelope;
  assert.equal(liveRoomChat(restored, 'synced').length, 3);
  assert.ok(restored.live.chat!.generation > initial.live.chat!.generation);
  restored.live.chat!.lines.length = 0;
  assert.equal(store.snapshot().live.chat.lines.length, 3, 'snapshots do not share mutable history');
});

test('session reset is atomic with published history and old source cannot repopulate it', async t => {
  const store = new SessionStore();
  t.after(() => store.close());
  await store.frame(frame());
  const oldId = store.state.id;
  const published: Envelope[] = [];
  const unsubscribe = store.subscribe(value => published.push(value as Envelope));
  t.after(unsubscribe);
  await store.command({ id: 'next', version: store.state.version, type: 'next-match' });
  assert.notEqual(store.state.id, oldId);
  assert.equal(store.snapshot().live.chat.sessionId, store.state.id);
  assert.deepEqual(store.snapshot().live.chat.lines, []);
  await store.frame(frame());
  assert.deepEqual(store.snapshot().live.chat.lines, []);
  await store.frame(frame([1, 2, 3]));
  const [{ id, ...content }] = store.snapshot().live.chat.lines;
  assert.ok(id);
  assert.deepEqual(content, line(3));
  assert.ok(published.every(value => value.live.chat!.sessionId === value.session.id));
});

test('failed session persistence never clears committed history or exposes a new match', async t => {
  const store = new SessionStore();
  t.after(() => store.close());
  await store.frame(frame());
  const initial = store.snapshot();
  store.save = async () => { throw new Error('disk unavailable'); };
  await assert.rejects(store.command({ id: 'next', version: store.state.version, type: 'next-match' }));
  assert.equal(store.state.id, initial.session.id);
  assert.deepEqual(store.snapshot().live.chat, initial.live.chat);
});

test('a cached history from another match never falls back to stale raw chat', async t => {
  const store = new SessionStore();
  t.after(() => store.close());
  await store.frame(frame());
  const value = store.snapshot() as Envelope;
  value.live.chat!.sessionId = 'another-match';
  assert.deepEqual(liveRoomChat(value, 'synced'), []);
});
