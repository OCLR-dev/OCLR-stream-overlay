import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SessionStore } from '../server/session/store.js';
import { seriesOf } from '../server/session/model.js';

async function harness(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = new SessionStore();
  t.after(() => store.close());
  const cmd = (type, payload = {}) => store.command({ id: randomUUID(), version: store.state.version, type, payload });
  await cmd('setup', {
    title: 'Pick 场景计时 · 合成测试',
    stage: 'group',
    mode: '3v3',
    source: '4x3',
    teams: { a: { name: 'L', roster: [] }, b: { name: 'R', roster: [] } },
    pool: [1, 2, 3].map(i => ({ id: `m${i}`, label: `NM${i}`, mod: 'NM', beatmapId: i })),
  });
  await cmd('display', { scene: 'mappool' });
  const tick = async ms => { t.mock.timers.tick(ms); await store.tail; };
  return { store, cmd, tick, pick: (id = 'm1', team = 'a') => cmd('apply-pool-action', { entryId: id, action: 'pick', team }) };
}

test('a new manual Pick stays in Mappool for exactly 7500ms, then changes display only once', async t => {
  const h = await harness(t);
  await h.pick();
  const before = structuredClone(h.store.state);
  await h.tick(7499);
  assert.equal(h.store.state.scene, 'mappool');
  await h.tick(1);
  assert.equal(h.store.state.scene, 'playing');
  assert.equal(h.store.state.activePick.started, false);
  assert.deepEqual(seriesOf(h.store.state), { a: 0, b: 0 });
  assert.deepEqual(h.store.state.undo, before.undo);
  const version = h.store.state.version;
  await h.tick(10000);
  assert.equal(h.store.state.version, version);
});

test('a replacement Pick restarts the delay; unrelated EX and score updates do not', async t => {
  const h = await harness(t);
  await h.pick('m1');
  await h.tick(2000);
  await h.pick('m2');
  await h.tick(500);
  assert.equal(h.store.state.scene, 'mappool');
  await h.cmd('set-ex', { team: 'a' });
  await h.cmd('set-series', { a: 1, b: 0 });
  await h.tick(6999);
  assert.equal(h.store.state.scene, 'mappool');
  await h.tick(1);
  assert.equal(h.store.state.scene, 'playing');
  assert.equal(h.store.state.activePick.entryId, 'm2');
});

for (const kind of ['display', 'same-display', 'undo', 'pause', 'scenes-off', 'next-match', 'disconnect', 'series-end', 'close']) {
  test(`${kind} cancels the pending Pick transition and cannot be replayed by later snapshots`, async t => {
    const h = await harness(t);
    await h.pick();
    await h.tick(1000);
    if (kind === 'display') await h.cmd('display', { scene: 'roll' });
    if (kind === 'same-display') await h.cmd('display', { scene: 'mappool' });
    if (kind === 'undo') await h.cmd('undo');
    if (kind === 'pause') await h.cmd('pause', { kind: 'technical' });
    if (kind === 'scenes-off') await h.cmd('auto', { bp: true, scenes: false, results: true });
    if (kind === 'next-match') await h.cmd('next-match');
    if (kind === 'disconnect') await h.store.sourceStatus('disconnected');
    if (kind === 'series-end') await h.cmd('set-series', { a: 6, b: 0 });
    if (kind === 'close') h.store.close();
    const before = structuredClone(h.store.state);
    const stop = h.store.subscribe(() => {});
    h.store.snapshot();
    stop();
    await h.tick(7500);
    assert.deepEqual(h.store.state, before);
  });
}

test('loading an existing activePick never arms a new delay', async t => {
  const h = await harness(t);
  await h.pick();
  const restored = new SessionStore({ state: structuredClone(h.store.state) });
  t.after(() => restored.close());
  const restoredBefore = structuredClone(restored.state);
  await h.tick(7500);
  assert.equal(h.store.state.scene, 'playing');
  assert.deepEqual(restored.state, restoredBefore);
});

test('a server-observed room Pick uses the 7.5s delay, lobby map replacement resets it, and Playing cancels it', async t => {
  const h = await harness(t);
  const frame = (mapId, ipcState, now) => h.store.frame({
    beatmap: { id: mapId },
    tourney: {
      ipcState,
      teams: { left: 'L', right: 'R' },
      totalScore: { left: 0, right: 0 },
      players: [{ side: 'left', osuId: 1, score: 0 }, { side: 'right', osuId: 2, score: 0 }],
    },
  }, now);
  await h.cmd('set-bp-cursor', { current: { kind: 'pick', team: 'b' }, queue: [] });
  await frame(99, 1, 1000);
  await frame(1, 1, 1100);
  await frame(1, 1, 1600);
  assert.equal(h.store.state.activePick.entryId, 'm1');
  assert.equal(h.store.state.picks.m1.source, 'room-map');

  await h.tick(4000);
  assert.equal(h.store.state.scene, 'mappool');

  // Lobby replaces m1 -> m2 before Playing -> resets 7.5s timer!
  await frame(2, 1, 2100);
  await frame(2, 1, 2600);
  assert.equal(h.store.state.activePick.entryId, 'm2');
  await h.tick(7499);
  assert.equal(h.store.state.scene, 'mappool');
  await h.tick(1);
  assert.equal(h.store.state.scene, 'playing');

  await frame(2, 3, 2700);
  assert.equal(h.store.state.activePick.started, true);
  await h.cmd('display', { scene: 'roll' });
  await h.tick(7500);
  assert.equal(h.store.state.scene, 'roll');
});

test('an IPC map push restarts the 7.5-second Mappool hold after a Pick', async t => {
  const h = await harness(t);
  const frame = (mapId, now) => h.store.frame({
    beatmap: { id: mapId },
    tourney: {
      ipcState: 1,
      teams: { left: 'L', right: 'R' },
      totalScore: { left: 0, right: 0 },
      players: [{ side: 'left', osuId: 1, score: 0 }, { side: 'right', osuId: 2, score: 0 }],
    },
  }, now);
  await frame(99, 1000);
  await h.pick('m1');
  await h.tick(2000);
  await frame(1, 3000);
  await h.tick(7499);
  assert.equal(h.store.state.scene, 'mappool');
  await h.tick(1);
  assert.equal(h.store.state.scene, 'playing');
});

test('Bans and replay-last-map never arm a fresh Pick presentation delay', async t => {
  const h = await harness(t);
  await h.cmd('apply-pool-action', { entryId: 'm3', action: 'ban', team: 'b' });
  await h.tick(7500);
  assert.equal(h.store.state.scene, 'mappool');
  assert.equal(h.store.state.activePick, null);

  await h.pick('m1');
  await h.cmd('record-map-result', { entryId: 'm1', winner: 'a' });
  await h.cmd('replay-last-map');
  await h.tick(7500);
  assert.equal(h.store.state.scene, 'mappool');
  assert.equal(h.store.state.activePick.entryId, 'm1');
});
