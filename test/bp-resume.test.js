import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { SessionStore } from '../server/session/store.js';
import { newCustomSession, transition, seriesOf } from '../server/session/model.js';
import { sessionFromTemplate } from '../server/custom-template.js';
import { startCustomMatch } from '../server/custom-match.js';

const cmd = (s, type, payload = {}) => transition(s, { id: randomUUID(), version: s.version, type, payload });
const preset = s => cmd(s, 'set-bp-preset', { value: 'single-ban-alternate' });
const pool = Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, label: `NM${i}`, mod: 'NM', beatmapId: 810000 + i }));
function oldSession() {
  let s = newCustomSession();
  for (const [field, value] of [['bestOf', 9], ['pool', pool]]) s = cmd(s, 'setting', { field, value });
  return cmd(s, 'set-roll', { a: 99, b: 11, winner: 'a', banFirst: 'b', pickFirst: 'a' });
}

test('loading an old ruleless session never overwrites it with the bundled template; explicit enrolment resumes it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bp-upgrade-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.json');
  const old = oldSession();
  await writeFile(file, JSON.stringify(old));
  const template = JSON.parse(await readFile(new URL('../configs/mp5-xronicle-swiss-2.json', import.meta.url), 'utf8'));
  const store = await SessionStore.open(file, { initialState: () => sessionFromTemplate(template) });
  t.after(() => store.close());
  assert.deepEqual(store.state, old);
  assert.equal(store.state.bpCursor, null);
  await store.command({ id: randomUUID(), version: old.version, type: 'set-bp-preset', payload: { value: 'single-ban-alternate' } });
  assert.deepEqual([store.state.bpCursor.current.kind, store.state.bpCursor.current.team], ['ban', 'b']);
  assert.equal(store.state.mapResults.length, 0);
  assert.deepEqual(cmd(store.state, 'undo').match, old.match);
});

test('enrolling an active or recorded Pick preserves records and resumes the Blue successor once', () => {
  for (const recorded of [false, true]) {
    let s = oldSession();
    s = cmd(s, 'apply-pool-action', { entryId: 'm0', action: 'ban', team: 'b', slot: 0 });
    s = cmd(s, 'apply-pool-action', { entryId: 'm1', action: 'ban', team: 'a', slot: 0 });
    s = cmd(s, 'apply-pool-action', { entryId: 'm2', action: 'pick', team: 'a' });
    if (recorded) s = cmd(s, 'record-map-result', { entryId: 'm2', winner: 'a' });
    const before = structuredClone(s);
    s = preset(s);
    for (const key of ['bans', 'picks', 'activePick', 'mapResults', 'series', 'scene']) {
      assert.deepEqual(s[key], before[key], key);
    }
    if (!recorded) {
      assert.equal(s.bpCursor.current, null);
      assert.equal(s.bpCursor.queue[0].team, 'b');
      s = cmd(s, 'record-map-result', { entryId: 'm2', winner: 'a' });
    }
    assert.equal(s.bpCursor.current.team, 'b');
    assert.equal(s.bpCursor.current.kind, 'pick');
    const cursor = structuredClone(s.bpCursor);
    s = preset(s);
    assert.deepEqual(s.bpCursor, cursor);
    assert.deepEqual(cmd(preset(before), 'undo').mapResults, before.mapResults);
  }
});

test('late enrolment keeps unknown opening Bans unknown and alternates from the actual current picker', () => {
  let s = oldSession();
  s.roll.banFirst = null;
  s.roll.pickFirst = null;
  s = cmd(s, 'apply-pool-action', { entryId: 'm2', action: 'pick', team: 'b' });
  s = preset(s);
  assert.deepEqual(s.bans, { a: [null, null], b: [null, null] });
  assert.equal(s.bpCursor.current, null);
  assert.equal(s.bpCursor.queue[0].kind, 'pick');
  assert.equal(s.bpCursor.queue[0].team, 'a');
  s = cmd(s, 'record-map-result', { entryId: 'm2', winner: 'b' });
  assert.equal(s.bpCursor.current.team, 'a');
});

test('the simple preset follows real WebSocket room changes through both Bans, Red finish and Blue Pick', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bp-websocket-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = await startCustomMatch({
    port: 0,
    simulatorPort: 0,
    guard: false,
    sessionFile: join(dir, 'session.json'),
    initialState: () => preset(oldSession()),
  });
  t.after(() => app.stop());
  const until = async predicate => {
    const end = Date.now() + 4000;
    while (!predicate() && Date.now() < end) await delay(20);
    assert.ok(predicate());
  };
  await app.store.command({ id: randomUUID(), version: app.store.state.version, type: 'auto', payload: { ...app.store.state.auto, wsUrl: app.simulator.wsUrl } });
  await until(() => app.store.live.tosu.status === 'live');
  await delay(120);
  app.simulator.set({ mapId: 810000, ipcState: 1 });
  await until(() => app.store.state.bans.b[0] === 'm0');
  app.simulator.set({ mapId: 810001, ipcState: 1 });
  await until(() => app.store.state.bans.a[0] === 'm1');
  app.simulator.set({ mapId: 810002, ipcState: 1 });
  await until(() => app.store.state.activePick?.entryId === 'm2');
  assert.equal(app.store.state.activePick.team, 'a');

  app.simulator.set({ ipcState: 3 });
  await until(() => app.store.state.activePick?.started === true);
  app.simulator.set({ ipcState: 4, left: 100, right: 90 });
  await until(() => app.store.state.mapResults.length === 1);
  app.simulator.set({ ipcState: 1 });
  await until(() => app.store.state.bpCursor.current?.team === 'b');
  app.simulator.set({ mapId: 810003 });
  await until(() => app.store.state.activePick?.entryId === 'm3');
  assert.equal(app.store.state.activePick.team, 'b');
});

test('new room maps execute Roll → first Ban → second Ban → Red Pick → finish → Blue Pick without manual apply', async t => {
  const store = new SessionStore({ state: preset(oldSession()) });
  t.after(() => store.close());
  let now = 1000;
  const frame = (mapId, ipcState = 1) => store.frame({
    beatmap: { id: mapId },
    tourney: {
      ipcState,
      teams: { left: 'L', right: 'R' },
      totalScore: { left: 100, right: 90 },
      players: [{ side: 'left', osuId: 1, score: 100 }, { side: 'right', osuId: 2, score: 90 }],
    },
  }, now += 500);
  const change = async mapId => { await frame(mapId); await frame(mapId); };
  await frame(899999);
  await change(810000);
  assert.equal(store.state.bans.b[0], 'm0');
  await change(810001);
  assert.equal(store.state.bans.a[0], 'm1');
  await change(810002);
  assert.equal(store.state.activePick?.team, 'a');
  await frame(810002, 3);
  await frame(810002, 4);
  await frame(810002, 4);
  assert.deepEqual(seriesOf(store.state), { a: 1, b: 0 });
  await frame(810002, 1);
  assert.equal(store.state.bpCursor.current.team, 'b');
  await change(810003);
  assert.equal(store.state.activePick?.team, 'b');
  assert.equal(store.state.picks.m3.source, 'room-map');
});

test('enrolling a rule cannot transfer a pending old map event to a new action', async t => {
  const s = oldSession();
  const store = new SessionStore({ state: s });
  t.after(() => store.close());
  let now = 0;
  const frame = mapId => store.frame({
    beatmap: { id: mapId },
    tourney: { ipcState: 1, teams: { left: 'L', right: 'R' }, players: [{ side: 'left', osuId: 1 }, { side: 'right', osuId: 2 }] },
  }, now += 500);
  await frame(899999);
  await frame(810000);
  await store.command({ id: randomUUID(), version: store.state.version, type: 'set-bp-preset', payload: { value: 'single-ban-alternate' } });
  await frame(810000);
  assert.equal(store.state.bans.b[0], null);
  await frame(810001);
  await frame(810001);
  assert.equal(store.state.bans.b[0], 'm1');
});
