import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SessionStore } from '../server/session/store.js';
import { newSession, seriesOf } from '../server/session/model.js';
import { normalizeTosuV2 } from '../src/tosu.js';

const chartObjects = 6;
const zeroes = Array(8).fill(0);
const mapEntries = [
  { id: 'NM1', label: 'NM1', mod: 'NM', beatmapId: 101 },
  { id: 'NM2', label: 'NM2', mod: 'NM', beatmapId: 102 },
  { id: 'NM3', label: 'NM3', mod: 'NM', beatmapId: 103 },
  { id: 'FM1', label: 'FM1', mod: 'FM', beatmapId: 104 },
  { id: 'TB1', label: 'TB1', mod: 'TB', beatmapId: 105 },
];

function match(t) {
  const state = newSession();
  state.pool = mapEntries;
  const store = new SessionStore({ state });
  t.after(() => store.close());
  let at = 1000;
  let activeMapId = mapEntries[0].beatmapId;
  const cmd = (type, payload) => store.command({ id: crypto.randomUUID(), version: store.state.version, type, payload });
  const prepare = async (index, ex = false) => {
    activeMapId = mapEntries[index].beatmapId;
    if (mapEntries[index].mod !== 'TB') {
      await cmd('apply-pool-action', { entryId: mapEntries[index].id, action: 'pick', team: 'a' });
    }
    await cmd('set-ex', { team: ex ? 'a' : null });
  };
  const feed = (ipcState, scores = zeroes, opts = {}) => {
    const {
      map = activeMapId,
      counts = Array(8).fill(ipcState === 4 ? chartObjects : 0),
      ez = false,
      scoreVisible = true,
      missing,
      replacement,
      wrongSide,
      missingMods,
    } = opts;
    const clients = scores.map((score, ipcId) => ({
      ipcId,
      team: (ipcId < 4) !== (ipcId === wrongSide) ? 'left' : 'right',
      user: { id: ipcId === replacement ? 99 : ipcId + 1 },
      play: {
        score,
        mods: { name: ipcId === missingMods ? null : ez && ipcId === 0 ? 'NFEZ' : 'NF' },
        hits: { '0': 0, '50': 0, '100': 0, '300': counts[ipcId] },
      },
    })).filter(c => c.ipcId !== missing).reverse();
    const frame = normalizeTosuV2({
      state: { number: 2 },
      beatmap: { id: map, stats: { objects: { total: chartObjects } } },
      tourney: {
        ipcState,
        scoreVisible,
        team: { left: 'Red', right: 'Blue' },
        totalScore: { left: scores.slice(0, 4).reduce((a, b) => a + b, 0), right: scores.slice(4).reduce((a, b) => a + b, 0) },
        clients,
      },
    });
    return store.frame(frame, at += 500);
  };
  return { store, cmd, prepare, feed, get lastResult() { return store.state.mapResults.at(-1) || null; } };
}

const projected = snapshot => snapshot.live.tosu.data.tourney.competitionScore;
const totals = snapshot => projected(snapshot).totalScore;

test('4v4 → EX → 4v4 excludes residual slots only for the EX run and records the corrected winner once', async t => {
  const m = match(t);
  await m.prepare(0);
  await m.feed(1);
  await m.feed(3);
  const previous = [20, 20, 20, 100, 10, 10, 10, 900];
  await m.feed(4, previous);
  await m.feed(4, previous);
  assert.deepEqual(m.lastResult.finalScore, { a: 160, b: 930 });
  assert.deepEqual(seriesOf(m.store.state), { a: 0, b: 1 });

  await m.feed(1, previous); // leave Ranking
  await m.prepare(1, true);
  await m.feed(1, previous);
  let frame = await m.feed(3, previous, { counts: Array(8).fill(chartObjects) });
  assert.deepEqual(totals(frame), { left: null, right: null }, 'first Playing frame still contains prior game');
  frame = await m.feed(3, [0, 0, 0, 100, 0, 0, 0, 900]);
  assert.deepEqual(totals(frame), { left: 0, right: 0 });
  const final = [200, 180, 140, 100, 110, 100, 90, 900];
  frame = await m.feed(3, final, { counts: Array(8).fill(4) });
  assert.deepEqual(totals(frame), { left: 520, right: 300 });

  await m.cmd('setting', { field: 'mode', value: '3v3' });
  assert.deepEqual(totals(m.store.snapshot()), { left: 520, right: 300 }, 'changing mode mid-run does not change active EX scoring');
  await m.cmd('setting', { field: 'mode', value: '4v4' });
  assert.deepEqual(projected(frame).rawTotalScore, { left: 620, right: 1200 });
  assert.deepEqual(projected(frame).players.map(player => player.ipcId), [0, 1, 2, 4, 5, 6]);

  const early = { counts: [6, 6, 6, 6, 6, 6, 5, 6] };
  await m.feed(4, final, early);
  frame = await m.feed(4, final, early);
  assert.deepEqual(totals(frame), { left: 520, right: null });
  assert.deepEqual(seriesOf(m.store.state), { a: 0, b: 1 });

  await m.feed(4, final);
  const residualChanges = [...final.slice(0, 7), 950];
  frame = await m.feed(4, residualChanges);
  assert.deepEqual(m.lastResult.finalScore, { a: 520, b: 300 });
  assert.equal(m.lastResult.winner, 'a');
  assert.equal(m.lastResult.scoreCalculation.rule, 'ex-slots');
  assert.equal(m.lastResult.exDeducted, 'a');
  assert.deepEqual(m.store.state.ex.remaining, { a: 1, b: 2 });

  // Display reset to zero does not retract
  await m.feed(4, final);
  await m.feed(4, zeroes, { scoreVisible: false, counts: zeroes });
  assert.deepEqual(seriesOf(m.store.state), { a: 1, b: 1 });

  // Leave Ranking resets ex.team = null; next map is normal 4v4
  await m.feed(1, zeroes);
  assert.equal(m.store.state.ex.team, null);
  await m.prepare(2);
  await m.feed(1);
  frame = await m.feed(3, [40, 40, 40, 10, 20, 20, 20, 200]);
  assert.equal(projected(frame).rule, 'client');
  assert.deepEqual(totals(frame), { left: 130, right: 260 });
});

test('EX FM stacks EZ × 1.5 on active 6 slots, does not reuse replay baseline, and retracts late active score changes', async t => {
  const m = match(t);
  await m.prepare(3, true);
  await m.feed(1);
  await m.feed(3);
  const scores = [201, 40, 40, 900, 150, 120, 100, 800];
  let frame = await m.feed(3, scores, { ez: true, counts: Array(8).fill(3) });
  assert.deepEqual(totals(frame), { left: 382, right: 370 });
  frame = await m.feed(3, [221, ...scores.slice(1)], { missingMods: 0, counts: Array(8).fill(3) });
  assert.deepEqual(totals(frame), { left: 412, right: 370 });

  // Incomplete judgements -> does not award
  const incomplete = { ez: true, counts: [3, 3, 3, 6, 3, 3, 3, 6] };
  await m.feed(4, scores, incomplete);
  await m.feed(4, scores, incomplete);
  assert.equal(m.store.state.mapResults.length, 0);

  // Mid-game/pre-award return to Ready resets baseline; new run must see 0/0 again
  await m.feed(1, scores, incomplete);
  await m.cmd('set-ex', { team: 'a' });
  await m.feed(1, scores, incomplete);
  frame = await m.feed(3, scores, incomplete);
  assert.deepEqual(totals(frame), { left: null, right: null });
  await m.feed(3);
  await m.feed(4, scores, { ez: true });
  await m.feed(4, scores, { ez: true });
  assert.equal(m.lastResult.winner, 'a');
  assert.deepEqual(m.store.state.ex.remaining, { a: 1, b: 2 });

  // Active EX player score changes on same Ranking -> auto-retract win, mapResult and EX without blocking
  const changed = [201, 40, 40, 900, 150, 150, 100, 800];
  await m.feed(4, changed, { ez: true, scoreVisible: false });
  assert.equal(m.store.state.mapResults.length, 0);
  assert.deepEqual(seriesOf(m.store.state), { a: 0, b: 0 });
  assert.deepEqual(m.store.state.ex.remaining, { a: 2, b: 2 });
});

test('EX works without a Pick mark, rejects TB, waits for all fixed players and never replaces a locked participant', async t => {
  const m = match(t);
  // Enable EX on NM2 without marking Pick!
  await m.cmd('set-ex', { team: 'b' });
  await m.feed(1, zeroes, { map: 102 });
  let frame = await m.feed(3, zeroes, { map: 102, wrongSide: 2 });
  assert.deepEqual(totals(frame), { left: null, right: 0 });
  frame = await m.feed(3, zeroes, { map: 102 });
  assert.deepEqual(totals(frame), { left: 0, right: 0 });

  // Replacing a locked slot invalidates that side (no incident, no auto-award)
  const scores = [70, 60, 80, 900, 50, 50, 50, 800];
  frame = await m.feed(3, scores, { map: 102, replacement: 2 });
  assert.deepEqual(totals(frame), { left: null, right: 150 });
  await m.feed(4, scores, { map: 102, missing: 2 });
  await m.feed(4, scores, { map: 102, replacement: 2 });
  assert.deepEqual(seriesOf(m.store.state), { a: 0, b: 0 });

  // Switching to TB map clears EX and forbids enabling EX while on TB
  await m.feed(1, zeroes, { map: 105 });
  assert.equal(m.store.state.ex.team, null);
  await assert.rejects(m.cmd('set-ex', { team: 'a' }), /TB/);
});

test('EX keeps live and Ranking scores when ScoreV2 accuracy drops while rejecting judgement rollbacks and cleared-to-zero scores', async t => {
  const m = match(t);
  await m.prepare(1, true);
  await m.feed(1);
  let frame = await m.feed(3, [0, 0, 0, 999999, 0, 0, 0, 888888]);
  assert.deepEqual(totals(frame), { left: 0, right: 0 });

  const peak = [350000, 320000, 300000, 999999, 310000, 300000, 290000, 888888];
  frame = await m.feed(3, peak, { counts: [4, 4, 4, 6, 4, 4, 4, 6] });
  assert.deepEqual(totals(frame), { left: 970000, right: 900000 });

  // Mid-play ScoreV2 dip allowed
  const dipped = [342000, 320000, 295000, 999999, 305000, 300000, 290000, 888888];
  frame = await m.feed(3, dipped, { counts: [5, 4, 4, 6, 5, 4, 4, 6] });
  assert.deepEqual(totals(frame), { left: 957000, right: 895000 });

  // Judgement rollback rejected
  frame = await m.feed(3, dipped, { counts: [4, 4, 4, 6, 5, 4, 4, 6] });
  assert.deepEqual(totals(frame), { left: null, right: 895000 });

  // Cleared-to-zero on Ranking rejected even when judgements are complete
  const clearedRed = [0, 0, 0, 999999, 300000, 295000, 285000, 888888];
  await m.feed(4, clearedRed, { counts: [6, 6, 6, 6, 6, 6, 6, 6] });
  frame = await m.feed(4, clearedRed, { counts: [6, 6, 6, 6, 6, 6, 6, 6] });
  assert.deepEqual(totals(frame), { left: null, right: 880000 });
  assert.deepEqual(seriesOf(m.store.state), { a: 0, b: 0 });

  // Genuine ScoreV2 final records once
  const final = [340000, 315000, 290000, 999999, 300000, 295000, 285000, 888888];
  await m.feed(4, final, { counts: [6, 6, 6, 6, 6, 6, 6, 6] });
  frame = await m.feed(4, final, { counts: [6, 6, 6, 6, 6, 6, 6, 6] });
  assert.deepEqual(totals(frame), { left: 945000, right: 880000 });
  assert.deepEqual(m.lastResult.finalScore, { a: 945000, b: 880000 });
  assert.equal(m.lastResult.winner, 'a');
  assert.deepEqual(seriesOf(m.store.state), { a: 1, b: 0 });
});

test('EX still allows a genuine zero-point player who never scored above zero', async t => {
  const m = match(t);
  await m.prepare(1, true);
  await m.feed(1);
  await m.feed(3, zeroes);
  const scores = [0, 200000, 200000, 999999, 100000, 100000, 100000, 888888];
  let frame = await m.feed(3, scores, { counts: [4, 4, 4, 6, 4, 4, 4, 6] });
  assert.deepEqual(totals(frame), { left: 400000, right: 300000 });
  await m.feed(4, scores);
  frame = await m.feed(4, scores);
  assert.deepEqual(m.lastResult.finalScore, { a: 400000, b: 300000 });
  assert.equal(m.lastResult.winner, 'a');
});

test('EX stays continuous across real Windows ScoreV2 Playing recording with residual scores in slots 3 and 7', async t => {
  const state = newSession();
  state.pool = [{ id: 'DT1', label: 'DT1', mod: 'DT', beatmapId: 1624401 }];
  const store = new SessionStore({ state });
  t.after(() => store.close());
  const cmd = (type, payload) => store.command({ id: crypto.randomUUID(), version: store.state.version, type, payload });
  await cmd('apply-pool-action', { entryId: 'DT1', action: 'pick', team: 'a' });
  await cmd('set-ex', { team: 'a' });

  const rows = readFileSync(new URL('../test-data/tosu/windows-2026-10-31/frames.ndjson', import.meta.url), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line))
    .filter(row => row.event === 'frame' && row.beatmapId === 1624401 && [1, 3].includes(row.ipcState));
  const readyRow = rows.findLast(row => row.ipcState === 1);
  const playingRows = rows.filter(row => row.ipcState === 3);
  assert.ok(readyRow && playingRows.length > 500);

  const residual = [
    { ipcId: 3, team: 'left', user: { id: 999004 }, play: { score: 912345, mods: { name: 'DTNF' }, hits: { '0': 0, '50': 0, '100': 0, '300': 640 } } },
    { ipcId: 7, team: 'right', user: { id: 999008 }, play: { score: 876543, mods: { name: 'DTNF' }, hits: { '0': 0, '50': 0, '100': 0, '300': 640 } } },
  ];
  const toExFrame = row => {
    const active = row.clients.map((client, index) => ({
      ipcId: index < 3 ? index : index + 1,
      team: index < 3 ? 'left' : 'right',
      user: { id: client.osuId },
      play: { score: client.score, mods: { name: 'DTNF' }, hits: client.hits },
    }));
    const all = [...active, ...residual];
    return normalizeTosuV2({
      state: { number: 22 },
      beatmap: { id: row.beatmapId, stats: { objects: { total: row.clients[0].objects } } },
      tourney: {
        ipcState: row.ipcState,
        scoreVisible: row.scoreVisible,
        team: { left: 'Red', right: 'Blue' },
        totalScore: {
          left: all.filter(c => c.team === 'left').reduce((sum, c) => sum + c.play.score, 0),
          right: all.filter(c => c.team === 'right').reduce((sum, c) => sum + c.play.score, 0),
        },
        clients: all,
      },
    });
  };

  let at = 1000;
  await store.frame(toExFrame(readyRow), at += 200);
  let scoreDropFrames = 0;
  let prev = null;
  for (const row of playingRows) {
    if (prev && row.clients.some((c, i) => c.score < prev.clients[i].score)) scoreDropFrames++;
    prev = row;
    const snapshot = await store.frame(toExFrame(row), at += 150);
    const expectedLeft = row.clients.slice(0, 3).reduce((sum, c) => sum + c.score, 0);
    const expectedRight = row.clients.slice(3, 6).reduce((sum, c) => sum + c.score, 0);
    assert.deepEqual(totals(snapshot), { left: expectedLeft, right: expectedRight });
  }
  assert.ok(scoreDropFrames > 50, 'real Windows ScoreV2 recording must exercise genuine score decreases');
});

test('P1.5: enabling or switching EX mid-Playing reuses observed 4v4 start reset for live scoring and Ranking auto-award', async t => {
  const m = match(t);
  await m.prepare(1, false); // EX initially OFF
  await m.feed(1);
  await m.feed(3, [0, 0, 0, 999999, 0, 0, 0, 888888]);
  const mid = [200, 180, 140, 999999, 110, 100, 90, 888888];
  await m.feed(3, mid, { counts: [3, 3, 3, 6, 3, 3, 3, 6] });

  // Operator enables EX during Playing (and even switches EX team)
  await m.cmd('set-ex', { team: 'a' });
  await m.cmd('set-ex', { team: 'b' });
  const final = [250, 200, 150, 999999, 120, 110, 100, 888888];
  const playingSnap = await m.feed(3, final, { counts: [5, 5, 5, 6, 5, 5, 5, 6] });
  assert.equal(projected(playingSnap).rule, 'ex-slots');
  assert.deepEqual(totals(playingSnap), { left: 600, right: 330 });

  await m.feed(4, final, { counts: [6, 6, 6, 6, 6, 6, 6, 6] });
  await m.feed(4, final, { counts: [6, 6, 6, 6, 6, 6, 6, 6] });
  assert.equal(m.lastResult?.winner, 'a');
  assert.deepEqual(m.lastResult?.finalScore, { a: 600, b: 330 });
  assert.equal(m.lastResult?.exDeducted, 'b');
  assert.deepEqual(m.store.state.ex.remaining, { a: 2, b: 1 });
});

test('P1.10: EX auto-retracts when two active slots shift scores with unchanged team total, while ignoring residual slots', async t => {
  const m = match(t);
  await m.prepare(1, true);
  await m.feed(1);
  await m.feed(3, [0, 0, 0, 999999, 0, 0, 0, 888888]);
  const initial = [300, 200, 100, 999999, 150, 150, 100, 888888];
  await m.feed(3, initial, { counts: [4, 4, 4, 6, 4, 4, 4, 6] });
  await m.feed(4, initial);
  await m.feed(4, initial);
  assert.deepEqual(seriesOf(m.store.state), { a: 1, b: 0 });
  assert.equal(m.store.state.mapResults.length, 1);

  // Residual slot 7 change does NOT retract
  await m.feed(4, [300, 200, 100, 999999, 150, 150, 100, 777777]);
  assert.deepEqual(seriesOf(m.store.state), { a: 1, b: 0 });

  // Active EX slots shift 300+200 -> 350+150 (same team total 600) -> MUST retract!
  await m.feed(4, [350, 150, 100, 999999, 150, 150, 100, 777777]);
  assert.deepEqual(seriesOf(m.store.state), { a: 0, b: 0 });
  assert.equal(m.store.state.mapResults.length, 0);
  assert.deepEqual(m.store.state.ex.remaining, { a: 2, b: 2 });
});
