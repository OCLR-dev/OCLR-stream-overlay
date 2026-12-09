import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as model from '../server/session/model.js';
import { SessionStore } from '../server/session/store.js';

const cmd = (s, type, payload = {}) => model.transition(s, { id: randomUUID(), version: s.version, type, payload });
const pool = [
  { id: 'nm', label: 'NM1', mod: 'NM', beatmapId: 100 },
  { id: 'nm2', label: 'NM2', mod: 'NM', beatmapId: 103 },
  { id: 'tb', label: 'TB1', mod: 'TB', beatmapId: 101 },
];

function setup(stage = 'group') {
  return cmd(model.newSession(), 'setup', {
    title: 'TB 隔离合成测试',
    stage,
    mode: '4v4',
    source: '4x3',
    teams: { a: { name: 'L', roster: [] }, b: { name: 'R', roster: [] } },
    pool,
  });
}

for (const [stage, tie] of [['group', 5], ['final', 6]]) {
  test(`${stage} deciding score (${tie}:${tie}) stops ordinary Pick allocation; TB enters Playing and auto-awards directly`, async t => {
    let s = setup(stage);
    s = cmd(s, 'set-roll', { a: 80, b: 20, banFirst: 'a', pickFirst: 'a' });
    s = cmd(s, 'set-bp-cursor', { mode: 'roll', current: { kind: 'pick', team: 'a' }, queue: [{ kind: 'pick', team: 'b' }] });
    s = cmd(s, 'set-series', { a: tie, b: tie });
    assert.equal(model.isTiebreakerScore(s), true);

    const store = new SessionStore({ state: s });
    t.after(() => store.close());
    let now = 1000;
    const feed = (mapId, ipcState, left = 900000, right = 800000) => store.frame({
      beatmap: { id: mapId },
      tourney: {
        ipcState,
        teams: { left: 'L', right: 'R' },
        totalScore: { left, right },
        players: [{ side: 'left', osuId: 1, score: left }, { side: 'right', osuId: 2, score: right }],
      },
    }, now += 500);

    // Baseline on NM1, switch to NM2 at deciding score -> must NOT allocate normal Pick
    await feed(100, 1);
    await feed(103, 1);
    await feed(103, 1);
    assert.equal(store.state.activePick, null);
    assert.equal(store.state.picks.nm2, undefined);

    // Switch to TB without preparing TB -> auto switches to Playing & auto-awards TB with pickedBy: null, exTeam: null
    await feed(101, 1);
    await feed(101, 3);
    assert.equal(store.state.scene, 'playing');
    await feed(101, 4, 950000, 800000);
    await feed(101, 4, 950000, 800000);
    assert.deepEqual(store.state.series, { a: tie + 1, b: tie });
    assert.equal(store.state.mapResults.length, 1);
    assert.equal(store.state.mapResults[0].entryId, 'tb');
    assert.equal(store.state.mapResults[0].mod, 'TB');
    assert.equal(store.state.mapResults[0].pickedBy, null);
    assert.equal(store.state.mapResults[0].exTeam, null);
    assert.equal(model.canShowWinner(store.state, 'a'), true);
  });
}

test('TB cannot be banned or marked as ordinary Pick, and forbids EX', () => {
  const s = setup();
  assert.throws(() => cmd(s, 'apply-pool-action', { entryId: 'tb', action: 'ban', team: 'a' }), /TB/);
  assert.throws(() => cmd(s, 'apply-pool-action', { entryId: 'tb', action: 'pick', team: 'a' }), /TB/);
  assert.throws(() => cmd(s, 'set-ban-slot', { team: 'a', slot: 0, entryId: 'tb' }), /TB/);
});

test('TB result can be updated, deleted, and replayed via replay-last-map', () => {
  let s = cmd(setup('group'), 'set-series', { a: 5, b: 5 });
  s = cmd(s, 'set-ex', { team: 'a' });
  s = cmd(s, 'record-map-result', { entryId: 'tb', winner: 'a' });
  assert.deepEqual(s.series, { a: 6, b: 5 });
  assert.equal(s.mapResults[0].exTeam, null);
  assert.equal(s.mapResults[0].exDeducted, null);
  assert.deepEqual(s.ex.remaining, { a: 2, b: 2 });

  s = cmd(s, 'update-map-result', { id: s.mapResults[0].id, winner: 'b' });
  assert.deepEqual(s.series, { a: 5, b: 6 });

  s = cmd(s, 'replay-last-map');
  assert.deepEqual(s.series, { a: 5, b: 5 });
  assert.equal(s.mapResults.length, 0);
  assert.equal(s.activePick, null);
});
