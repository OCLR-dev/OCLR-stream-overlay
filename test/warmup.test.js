import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SessionStore } from '../server/session/store.js';
import { newSession, transition } from '../server/session/model.js';
import { shouldShowRoomTotals } from '../ui/liveScores.ts';

const send = (state, type, payload = {}) => transition(state, { id: randomUUID(), version: state.version, type, payload });

function harness(t, picked = false) {
  let s = send(newSession(), 'setup', {
    title: 'Warm-up test',
    stage: 'group',
    mode: '3v3',
    source: '4x3',
    teams: { a: { name: 'Red', roster: [] }, b: { name: 'Blue', roster: [] } },
    pool: [1, 2, 3].map(i => ({ id: `m${i}`, label: `NM${i}`, mod: 'NM', beatmapId: 1000 + i })),
  });
  s = send(s, 'display', { scene: 'mappool' });
  s = send(s, 'set-bp-cursor', { current: { kind: picked ? 'pick' : 'ban', team: 'a', slot: picked ? null : 0 }, queue: [{ kind: 'pick', team: 'b' }] });
  if (picked) s = send(s, 'apply-pool-action', { entryId: 'm1', action: 'pick', team: 'a' });
  let store = new SessionStore({ state: s });
  t.after(() => store.close());
  let now = Date.now();
  return {
    get store() { return store; },
    get s() { return store.state; },
    cmd(type, payload = {}) { return store.command({ id: randomUUID(), version: store.state.version, type, payload }); },
    feed(id, ipc, left = 900, right = 800) {
      return store.frame({
        beatmap: { id },
        tourney: {
          ipcState: ipc,
          teams: { left: 'Red', right: 'Blue' },
          totalScore: { left, right },
          players: [{ side: 'left', osuId: 1, score: left }, { side: 'right', osuId: 2, score: right }],
        },
      }, now += 500);
    },
    restart() {
      const saved = structuredClone(store.state);
      store.close();
      store = new SessionStore({ state: saved });
    },
  };
}

const formal = s => JSON.stringify([s.bpCursor, s.bans, s.picks, s.activePick, s.mapResults, s.series, s.scene, s.winner, s.winnerConfirmed, s.ex]);

test('manual warmup survives restart and telemetry during warmup never creates results or advances BP', async t => {
  const h = harness(t);
  await h.feed(999, 1);
  await h.cmd('warmup', { enabled: true });
  const before = formal(h.s);
  for (const id of [1001, 1002, 999]) {
    for (const ipc of [1, 1, 3, 3, 4, 4, 1]) await h.feed(id, ipc);
  }
  assert.equal(formal(h.s), before);
  assert.equal(h.s.warmup, true);
  assert.deepEqual(h.store.snapshot().session.series, { a: 0, b: 0 });
  assert.deepEqual([h.s.auto.bp, h.s.auto.scenes, h.s.auto.results], [true, true, true]);

  h.restart();
  assert.equal(h.s.warmup, true);
  await h.feed(1001, 4);
  assert.equal(formal(h.s), before);

  // Manual pool actions still work during warmup
  await h.cmd('apply-pool-action', { entryId: 'm1', action: 'ban', team: 'a' });
  assert.equal(h.s.bans.a[0], 'm1');
  assert.equal(h.s.warmup, true);
});

test('warmup prevents auto-awarding while enabled; turning warmup off before Playing allows normal auto-award', async t => {
  const h = harness(t, true);
  await h.feed(1001, 1);
  await h.cmd('warmup', { enabled: true });
  await h.feed(1001, 3);
  await h.feed(1001, 4);
  await h.feed(1001, 4);
  assert.deepEqual(h.s.series, { a: 0, b: 0 });
  assert.equal(h.s.mapResults.length, 0);

  await h.feed(1001, 1);
  await h.cmd('warmup', { enabled: false });
  await h.feed(1001, 3);
  await h.feed(1001, 4);
  await h.feed(1001, 4);
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
  assert.equal(h.s.mapResults.length, 1);
});

test('roomTotals is only active on Playing and stays false on mappool/pause even during warmup with live scores', () => {
  assert.equal(shouldShowRoomTotals('playing', false, true, "1'234'567", "1'111'111"), true);
  assert.equal(shouldShowRoomTotals('playing', true, true, '—', '—'), true);
  assert.equal(shouldShowRoomTotals('mappool', false, true, "1'234'567", "1'111'111"), false);
  assert.equal(shouldShowRoomTotals('pause', false, true, "1'234'567", "1'111'111"), false);
  assert.equal(shouldShowRoomTotals('mappool', true, true, "1'234'567", "1'111'111"), false);
  assert.equal(shouldShowRoomTotals('pause', true, true, '—', '—'), false);
});
