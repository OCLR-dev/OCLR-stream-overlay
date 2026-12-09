import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { newSession, transition, seriesOf } from '../server/session/model.js';
import { SessionStore } from '../server/session/store.js';

const send = (s, type, payload = {}) => transition(s, { id: randomUUID(), version: s.version, type, payload });

function prepared(tiedMapPolicy) {
  let s = send(newSession(), 'import-streaming', {
    title: '平局操作隔离回归',
    stage: 'exhibition',
    mode: '1v1',
    source: '4x3',
    teams: { a: { name: '测试红队', roster: [] }, b: { name: '测试蓝队', roster: [] } },
    pool: [{ id: 'nm2', beatmapId: 102, label: 'NM2', mod: 'NM' }],
    exhibition: { roundName: '隔离测试', series: { type: 'fixed_maps', count: 3, allowDraw: true }, tiedMapPolicy, autoResults: true },
  });
  s = send(s, 'auto', { bp: false, scenes: true, results: true, profile: 'stable-tourney', left: '测试红队', right: '测试蓝队' });
  return send(s, 'apply-pool-action', { entryId: 'nm2', action: 'pick', team: 'a' });
}

test('a tied attempt with require_replay does not award; replaying the map auto-awards cleanly', async t => {
  const store = new SessionStore({ state: prepared('require_replay') });
  t.after(() => store.close());
  let now = Date.now();
  const frame = async (ipc, a = 500, b = 500) => {
    now += 1000;
    await store.frame({
      beatmap: { id: 102 },
      tourney: {
        ipcState: ipc,
        teams: { left: '测试红队', right: '测试蓝队' },
        totalScore: { left: a, right: b },
        players: [{ side: 'left', osuId: 1, score: a }, { side: 'right', osuId: 2, score: b }],
      },
    }, now);
  };

  for (const ipc of [1, 3, 3, 4, 4, 4]) await frame(ipc);
  assert.equal(store.state.mapResults.length, 0);
  assert.deepEqual(seriesOf(store.state), { a: 0, b: 0 });

  // Replay directly (zero operator action needed!)
  for (const ipc of [1, 3, 3, 4, 4, 4]) await frame(ipc, 800, 900);
  assert.equal(store.state.mapResults.length, 1);
  assert.equal(store.state.mapResults[0].winner, 'b');
  assert.deepEqual(seriesOf(store.state), { a: 0, b: 1 });
});

test('a counted draw can be updated to either team, restored to draw, and deleted', () => {
  let s = prepared('count_as_draw');
  s = send(s, 'record-map-result', { entryId: 'nm2', winner: null });
  const resultId = s.mapResults[0].id;
  for (const [winner, expected] of [['b', { a: 0, b: 1 }], [null, { a: 0, b: 0 }], ['a', { a: 1, b: 0 }], [null, { a: 0, b: 0 }]]) {
    s = send(s, 'update-map-result', { id: resultId, winner });
    assert.deepEqual(seriesOf(s), expected);
    assert.equal(s.mapResults.length, 1);
  }
  s = send(s, 'delete-map-result', { id: resultId });
  assert.equal(s.mapResults.length, 0);
  assert.deepEqual(seriesOf(s), { a: 0, b: 0 });
});
