import test from 'node:test';
import assert from 'node:assert/strict';
import { retainRankingScores } from '../ui/rankingScoreHold.ts';

const fixture = () => ({
  session: {
    id: 'match-1',
    warmup: false,
    auto: { left: 'L', right: 'R' },
    pool: [{ id: 'map', beatmapId: 101 }],
    activePick: null,
    mapResults: [{ id: 'res-1', entryId: 'map', beatmapId: 101, finalScore: { a: 1234, b: 1000 } }],
  },
  live: {
    tosu: {
      status: 'live',
      data: {
        beatmap: { id: 101 },
        tourney: { ipcState: 4, scoreVisible: true, totalScore: { left: 1234, right: 1000 } },
      },
    },
  },
}) as any;

for (const scene of ['playing', 'map-result']) {
  test(`${scene} holds final totals through hidden zeros, Idle and disconnection until Mappool`, () => {
    const value = fixture();
    let held = retainRankingScores(value, 'synced', scene, null);
    assert.deepEqual(held?.scores, { left: 1234, right: 1000 });
    Object.assign(value.live.tosu.data.tourney, { scoreVisible: false, totalScore: { left: 0, right: 0 } });
    held = retainRankingScores(value, 'synced', scene, held);
    assert.deepEqual(held?.scores, { left: 1234, right: 1000 });
    value.live.tosu.data.tourney.ipcState = 1;
    held = retainRankingScores(value, 'synced', scene, held);
    assert.deepEqual(held?.scores, { left: 1234, right: 1000 });
    value.live.tosu.status = 'disconnected';
    held = retainRankingScores(value, 'disconnected', scene, held);
    assert.deepEqual(held?.scores, { left: 1234, right: 1000 });
    assert.equal(retainRankingScores(value, 'disconnected', 'mappool', held), null);
  });
}

test('a live Ranking display without a saved mapResult retains its complete pair and never mixes missing sides', () => {
  const value = fixture();
  value.session.mapResults = [];
  const held = retainRankingScores(value, 'synced', 'playing', null);
  assert.deepEqual(held?.scores, { left: 1234, right: 1000 });
  value.live.tosu.data.tourney.totalScore = { left: null, right: 1500 };
  assert.deepEqual(retainRankingScores(value, 'synced', 'playing', held)?.scores, { left: 1234, right: 1000 });
  value.live.tosu.data.tourney.totalScore = { left: 0, right: 1000 };
  assert.deepEqual(retainRankingScores(value, 'synced', 'playing', held)?.scores, { left: 0, right: 1000 });
});

test('a new match, map, unstarted activePick, room or Playing cannot inherit an old displayed result', () => {
  const original = fixture();
  const held = retainRankingScores(original, 'synced', 'playing', null);
  for (const change of [
    (value: any) => { value.session.id = 'other'; },
    (value: any) => { value.live.tosu.data.beatmap.id = 202; },
    (value: any) => { value.session.activePick = { entryId: 'map', team: 'a', at: '2026-12-09T00:05:00.000Z', started: false }; value.live.tosu.data.tourney.ipcState = 1; },
    (value: any) => { value.session.auto.left = 'other'; },
    (value: any) => { value.live.tosu.data.tourney.ipcState = 3; },
  ]) {
    const value = fixture();
    value.session.mapResults = [];
    value.live.tosu.data.tourney.scoreVisible = false;
    change(value);
    assert.equal(retainRankingScores(value, 'synced', 'playing', held), null);
  }
});

test('manual finalScore updates replace the held pair immediately', () => {
  const value = fixture();
  const held = retainRankingScores(value, 'synced', 'playing', null);
  value.session.mapResults[0].finalScore = { a: 1100, b: 1400 };
  assert.deepEqual(retainRankingScores(value, 'synced', 'playing', held)?.scores, { left: 1100, right: 1400 });
});
