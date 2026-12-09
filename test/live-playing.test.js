import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../server/session/store.js';
import { newSession, seriesOf } from '../server/session/model.js';

function harness(t) {
  const state = newSession();
  const store = new SessionStore({ state });
  t.after(() => store.close());
  let now = 1000;
  const frame = (ipc = 3, patch = {}) => store.frame({
    beatmap: { id: 2635981 },
    tourney: {
      ipcState: ipc,
      teams: { left: '测试红', right: '测试蓝' },
      totalScore: { left: 100, right: 90 },
      players: [],
      ...patch,
    },
  }, now += 500);
  const cmd = (type, payload) => store.command({ id: crypto.randomUUID(), version: store.state.version, type, payload });
  return { store, frame, cmd };
}

test('mid-match initialization can retain explicit room settings, archive the match, resume Playing and undo once', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'oclr-mid-initialize-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { store, frame, cmd } = harness(t);
  store.file = join(dir, 'session.json');
  await cmd('set-series', { a: 2, b: 1 });
  await frame();
  const before = structuredClone(store.state);
  await cmd('next-match', { keepRoomBinding: true });
  assert.notEqual(store.state.id, before.id);
  assert.deepEqual(store.state.auto, before.auto);
  assert.deepEqual(store.state.pool, []);
  assert.deepEqual(store.state.mapResults, []);
  const archived = JSON.parse(await readFile(join(dir, 'archive', `${before.id}-${before.version}.json`), 'utf8'));
  assert.deepEqual(archived, before);
  await frame();
  assert.equal(store.state.scene, 'playing');
  await frame(4);
  await frame(4);
  assert.deepEqual(seriesOf(store.state), { a: 0, b: 0 });
  await cmd('undo');
  assert.equal(store.state.id, before.id);
  assert.deepEqual(seriesOf(store.state), { a: 2, b: 1 });
  const restored = await SessionStore.open(store.file);
  t.after(() => restored.close());
  assert.equal(restored.state.id, before.id);
});

test('full initialization clears room binding by default; unverified names cannot be retained', async t => {
  const h = harness(t);
  await h.cmd('next-match');
  assert.equal(h.store.state.auto.profile, 'unverified');
  assert.equal(h.store.state.auto.left, '');
  assert.equal(h.store.state.auto.right, '');
  await assert.rejects(h.cmd('next-match', { keepRoomBinding: true }), /尚未收到/);
});

test('default automation joins Playing mid-map with no pool/BP; Ranking never backfills a win without observed start', async t => {
  const { store, frame } = harness(t);
  await frame(3, { players: [{ side: 'left', osuId: 1, score: 100 }, { side: 'right', osuId: 2, score: 90 }] });
  assert.equal(store.state.scene, 'playing');
  assert.deepEqual(store.state.pool, []);
  assert.deepEqual(store.state.mapResults, []);
  for (let i = 0; i < 4; i++) {
    await frame(4, { players: [{ side: 'left', osuId: 1, score: 100 }, { side: 'right', osuId: 2, score: 90 }] });
  }
  assert.deepEqual(seriesOf(store.state), { a: 0, b: 0 });
  assert.deepEqual(store.state.mapResults, []);
});

test('manual scene stays during repeated Playing, then yields to a fresh Playing event', async t => {
  const { store, frame, cmd } = harness(t);
  await frame();
  await cmd('display', { scene: 'mappool' });
  await frame();
  await frame();
  assert.equal(store.state.scene, 'mappool');
  await frame(1);
  await frame(3);
  assert.equal(store.state.scene, 'playing');
  assert.equal(store.state.sceneOverride, null);
});

test('scene opt out, explicit pause and series end remain respected while room names come from tosu', async t => {
  const off = harness(t);
  off.store.state.auto.scenes = false;
  await off.frame();
  assert.equal(off.store.state.scene, 'waiting');
  off.store.state.auto.scenes = true;
  await off.frame(1);
  await off.frame(3);
  assert.equal(off.store.state.scene, 'playing');

  const paused = harness(t);
  await paused.cmd('pause', { kind: 'technical' });
  await paused.frame();
  assert.equal(paused.store.state.scene, 'pause');

  const wrong = harness(t);
  await wrong.frame(3, { teams: { left: '其他房间', right: '测试蓝' } });
  assert.equal(wrong.store.state.scene, 'playing');
  assert.equal(wrong.store.state.auto.left, '其他房间');

  const ended = harness(t);
  await ended.cmd('set-series', { a: 6, b: 0 });
  await ended.frame();
  assert.equal(ended.store.state.scene, 'waiting');
});

test('room discovery preserves explicit pause and opt outs, supports equal names and does not consume undo', async t => {
  const { store, frame, cmd } = harness(t);
  store.state.auto.results = false;
  await cmd('pause', { kind: 'technical' });
  const depth = store.state.undo.length;
  await frame(3, { teams: { left: '同名队伍', right: '同名队伍' } });
  assert.equal(store.state.auto.left, '同名队伍');
  assert.equal(store.state.auto.right, '同名队伍');
  assert.equal(store.state.auto.results, false);
  assert.equal(store.state.scene, 'pause');
  assert.equal(store.state.undo.length, depth);
});
