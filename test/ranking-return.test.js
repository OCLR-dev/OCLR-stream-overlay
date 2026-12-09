import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SessionStore } from '../server/session/store.js';
import { newSession, seriesOf, transition } from '../server/session/model.js';
import { seedCommands } from '../tools/tosu-simulator/fixture.js';

function harness(t, state) {
  if (!state) {
    state = newSession();
    for (const [type, payload] of seedCommands().filter(([type]) => type !== 'auto')) {
      state = transition(state, { id: randomUUID(), version: state.version, type, payload });
    }
  }
  const store = new SessionStore({ state });
  t.after(() => store.close());
  let now = 1000;
  return {
    store,
    get s() { return store.state; },
    cmd(type, payload = {}) { return store.command({ id: randomUUID(), version: store.state.version, type, payload }); },
    frame(map = 710001, ipc = 1, left = 900, right = 800, elapsed = 500) {
      return store.frame({
        beatmap: { id: map },
        tourney: {
          ipcState: ipc,
          teams: { left: 'L', right: 'R' },
          totalScore: { left, right },
          players: [{ side: 'left', osuId: 1, score: left }, { side: 'right', osuId: 2, score: right }],
        },
      }, now += elapsed);
    },
    async change(map) { await this.frame(map); await this.frame(map); },
    async ranking(left = 900, right = 800) {
      await this.frame(799999);
      await this.change(720001);
      await this.change(730001);
      await this.change(710001);
      await this.frame(710001, 3);
      await this.frame(710001, 4, left, right);
      await this.frame(710001, 4, left, right);
    },
  };
}

for (const ipc of [1, 2]) {
  test(`Ranking exit to room IPC ${ipc} returns to Mappool, advances pending bpCursor, and next map auto-Picks`, async t => {
    const h = harness(t);
    await h.ranking();
    assert.equal(h.s.scene, 'playing');
    assert.equal(h.s.bpCursor.current, null);
    const depth = h.s.undo.length;

    await h.frame(710001, ipc);
    assert.equal(h.s.scene, 'mappool');
    assert.deepEqual(h.s.bpCursor.current, { kind: 'pick', team: 'b', slot: null, ordinal: 1 });
    assert.deepEqual(seriesOf(h.s), { a: 1, b: 0 });
    assert.equal(h.s.undo.length, depth);

    const version = h.s.version;
    await h.frame(710001, ipc);
    assert.equal(h.s.version, version);

    await h.change(710002);
    assert.equal(h.s.activePick.entryId, 'sim-nm2');
    assert.equal(h.s.picks['sim-nm2'].source, 'room-map');
  });
}

test('missing final scores do not award while room return still switches to Mappool and advances bpCursor', async t => {
  const h = harness(t);
  await h.ranking(null, null);
  assert.equal(h.s.mapResults.length, 0);
  await h.frame();
  assert.equal(h.s.scene, 'mappool');
  assert.deepEqual(seriesOf(h.s), { a: 0, b: 0 });
  await h.change(710002);
  assert.equal(h.s.activePick.entryId, 'sim-nm2');
});

test('brief Playing flashes from finished map do not steal Mappool while waiting for next Pick', async t => {
  const h = harness(t);
  await h.ranking();
  await h.frame();
  assert.equal(h.s.scene, 'mappool');
  await h.change(710002);
  assert.equal(h.s.activePick.entryId, 'sim-nm2');

  // Stale map 710001 briefly reports Playing -> does NOT steal Mappool
  for (let i = 0; i < 3; i++) {
    await h.frame(710001, 3, 900, 0, 150);
    assert.equal(h.s.scene, 'mappool');
  }
  // Actual NM2 starts Playing
  await h.frame(710002, 1);
  await h.frame(710002, 3);
  assert.equal(h.s.scene, 'playing');
  await h.frame(710002, 4);
  await h.frame(710002, 4);
  assert.deepEqual(seriesOf(h.s), { a: 2, b: 0 });
});

test('return ends a prior display override, while repeated room frames preserve a new manual display', async t => {
  const h = harness(t);
  await h.ranking();
  await h.cmd('display', { scene: 'roll' });
  await h.frame();
  assert.equal(h.s.scene, 'mappool');
  assert.equal(h.s.sceneOverride, null);
  await h.cmd('display', { scene: 'waiting' });
  await h.frame();
  assert.equal(h.s.scene, 'waiting');
  assert.ok(h.s.sceneOverride);
});

test('scene opt out, explicit pause and series end retain their display on Ranking exit', async t => {
  for (const mode of ['off', 'pause', 'ended']) {
    const h = harness(t);
    await h.ranking();
    if (mode === 'off') await h.cmd('auto', { bp: true, scenes: false, results: true });
    if (mode === 'pause') await h.cmd('pause', { kind: 'technical' });
    if (mode === 'ended') await h.cmd('set-series', { a: 6, b: 0 });
    const scene = h.s.scene;
    await h.frame();
    assert.equal(h.s.scene, scene, mode);
  }
});

test('a reconnect at Idle cannot replay a Ranking exit', async t => {
  const h = harness(t);
  await h.ranking();
  const restored = harness(t, structuredClone(h.s));
  await restored.frame();
  assert.equal(restored.s.scene, 'playing');
});

test('hidden zero aggregate cleanup does not retract a valid result, while changed positive client score retracts without blocking', async t => {
  const h = harness(t);
  await h.ranking();
  assert.deepEqual(seriesOf(h.s), { a: 1, b: 0 });
  const raw = {
    beatmap: { id: 710001 },
    tourney: {
      ipcState: 4,
      scoreVisible: false,
      teams: { left: 'L', right: 'R' },
      totalScore: { left: 0, right: 0 },
      players: [{ side: 'left', osuId: 1, score: 900 }, { side: 'right', osuId: 2, score: 800 }],
    },
  };
  await h.store.frame(raw, 10000);
  assert.deepEqual(seriesOf(h.s), { a: 1, b: 0 });

  await h.store.frame({
    ...raw,
    tourney: {
      ...raw.tourney,
      players: [{ side: 'left', osuId: 1, score: 1000 }, { side: 'right', osuId: 2, score: 800 }],
    },
  }, 10500);
  assert.deepEqual(seriesOf(h.s), { a: 0, b: 0 });
  assert.equal(h.s.mapResults.length, 0);
});
