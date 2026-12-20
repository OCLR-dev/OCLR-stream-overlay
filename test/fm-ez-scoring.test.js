import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { competitionScore } from '../server/session/scoring.js';
import { resultFacts } from '../server/session/room-facts.js';
import { SessionStore } from '../server/session/store.js';
import { newSession, seriesOf } from '../server/session/model.js';
import { normalizeTosuV2 } from '../src/tosu.js';

const entry = (id = 101, mod = 'FM') => ({ id: `${mod}${id}`, beatmapId: id, mod, label: `${mod}1`, title: '', artist: '', difficulty: '' });
const player = (id, side, score, mods = 'NF') => ({ osuId: id, side, score, mods });
const members = () => [player(1, 'left', 400000, 'NFEZ'), player(2, 'right', 500000)];
const totals = snapshot => snapshot.live.tosu.data?.tourney?.competitionScore?.totalScore ?? null;

function sample(ipcState = 3, players = members(), map = 101) {
  return normalizeTosuV2({
    state: { number: 2 },
    beatmap: { id: map },
    tourney: {
      ipcState,
      scoreVisible: true,
      team: { left: 'L', right: 'R' },
      totalScore: Object.fromEntries(['left', 'right'].map(side => [side, players.filter(p => p.side === side).reduce((sum, p) => sum + p.score, 0)])),
      clients: players.map(p => ({ team: p.side, user: { id: p.osuId }, play: { score: p.score, mods: { name: p.mods } } })),
    },
  });
}

function fixture() {
  const state = newSession();
  state.pool = [entry(), entry(102, 'NM')];
  return state;
}

function harness(t) {
  const store = new SessionStore({ state: fixture() });
  t.after(() => store.close());
  let now = 1000;
  return {
    store,
    cmd: (type, payload = {}) => store.command({ id: crypto.randomUUID(), version: store.state.version, type, payload }),
    feed: (ipc = 3, players = members(), map = 101, patch = {}) => {
      const frame = sample(ipc, players, map);
      Object.assign(frame.tourney, patch);
      return store.frame(frame, now += 500);
    },
    async prepare() {
      await this.cmd('apply-pool-action', { entryId: entry().id, action: 'pick', team: 'a' });
      await this.feed(1);
      await this.feed(3);
    },
    async finish() {
      await this.feed(4);
      await this.feed(4);
    },
  };
}

test('FM compensates the client score once, keeps source facts intact and reverses the winner', () => {
  const state = fixture();
  const frame = sample();
  const before = structuredClone(frame);
  const score = competitionScore(state, frame);
  assert.deepEqual(score.totalScore, { left: 600000, right: 500000 });
  assert.deepEqual(score.rawTotalScore, { left: 400000, right: 500000 });
  assert.equal(resultFacts(frame.tourney).complete, true);
  assert.deepEqual(frame, before);
  assert.deepEqual(competitionScore(state, frame), score);
});

for (const mods of ['EZ', 'HDEZ', 'EZHD', 'NFHDEZ', 'NF + HD + EZ', 'ez']) {
  test(`actual ${mods} gets the EZ multiplier`, () => {
    assert.equal(competitionScore(fixture(), sample(3, [player(1, 'left', 401, mods), player(2, 'right', 500)])).totalScore.left, 602);
  });
}

test('rounding is per player, multiple EZ players add, and valid zero remains zero', () => {
  const score = competitionScore(fixture(), sample(3, [
    player(1, 'left', 1, 'EZ'),
    player(2, 'left', 1, 'HDEZ'),
    player(3, 'left', 700000),
    player(4, 'right', 0, 'EZ'),
  ]));
  assert.deepEqual(score.totalScore, { left: 700004, right: 0 });
});

for (const mod of ['NM', 'HD', 'HR', 'DT', 'TB']) {
  test(`${mod} does not receive FM EZ compensation`, () => {
    const state = fixture();
    state.pool = [entry(101, mod)];
    assert.deepEqual(competitionScore(state, sample()).totalScore, { left: 400000, right: 500000 });
  });
}

for (const mods of [null, '', 'unknown', 'not-EZ']) {
  test(`missing or invalid Mods ${String(mods)} cannot become an unadjusted FM score`, () => {
    const score = competitionScore(fixture(), sample(3, [player(1, 'left', 400000, mods), player(2, 'right', 500000)]));
    assert.equal(score.totalScore.left, null);
    assert.equal(score.totalScore.right, 500000);
    assert.ok(score.reason);
  });
}

test('FM rejects missing, inconsistent, duplicate, unassigned and unsafe score inputs', () => {
  const changes = [
    frame => { frame.tourney.players[0].score = null; },
    frame => { frame.tourney.totalScore.left = null; },
    frame => { frame.tourney.totalScore.left++; },
    frame => { frame.tourney.players.push({ ...frame.tourney.players[0] }); },
    frame => { frame.tourney.players[0].side = null; },
    frame => { frame.tourney.players[0].score = Number.MAX_SAFE_INTEGER; frame.tourney.totalScore.left = Number.MAX_SAFE_INTEGER; },
  ];
  for (const change of changes) {
    const frame = sample();
    change(frame);
    assert.equal(competitionScore(fixture(), frame).totalScore.left, null);
  }
});

test('unknown/ambiguous pool slots expose raw scores; activePick disambiguates them', () => {
  const state = fixture();
  const frame = sample();
  state.pool.push(entry(101, 'NM'));
  const unknown = competitionScore(state, frame);
  assert.equal(unknown.rule, 'unknown');
  assert.ok(unknown.reason);
  assert.deepEqual(unknown.totalScore, frame.tourney.totalScore);

  state.activePick = { entryId: entry().id, team: 'a', at: new Date().toISOString(), started: true };
  assert.equal(competitionScore(state, frame).totalScore.left, 600000);

  frame.beatmap.id = 999;
  assert.equal(competitionScore(state, frame).rule, 'unknown');
});

test('published totals drive live display, saved Ranking, win and reload without double compensation', async t => {
  const h = harness(t);
  await h.prepare();
  const live = h.store.snapshot();
  assert.deepEqual(totals(live), { left: 600000, right: 500000 });
  assert.deepEqual(live.live.tosu.data.tourney.totalScore, { left: 400000, right: 500000 });

  await h.finish();
  const result = h.store.state.mapResults[0];
  assert.deepEqual(result.finalScore, { a: 600000, b: 500000 });
  assert.equal(result.winner, 'a');
  assert.deepEqual(seriesOf(h.store.state), { a: 1, b: 0 });
  assert.equal(result.scoreCalculation.players[0].rawScore, 400000);

  for (let i = 0; i < 3; i++) await h.feed(4);
  assert.deepEqual(seriesOf(h.store.state), { a: 1, b: 0 });
  assert.equal(h.store.state.mapResults.length, 1);

  await h.feed(4, members(), 101, { totalScore: { left: 0, right: 0 }, scoreVisible: false });
  assert.deepEqual(seriesOf(h.store.state), { a: 1, b: 0 });

  const dir = await mkdtemp(join(tmpdir(), 'oclr-fm-ez-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  h.store.file = join(dir, 'session.json');
  await h.store.save(h.store.state);
  const restored = await SessionStore.open(h.store.file);
  t.after(() => restored.close());
  assert.deepEqual(restored.state.mapResults[0].scoreCalculation, result.scoreCalculation);
  assert.deepEqual(restored.state.mapResults[0].finalScore, { a: 600000, b: 500000 });
});

test('joining FM mid-map gets compensated totals without backfilling a win', async t => {
  const h = harness(t);
  await h.feed();
  assert.equal(totals(h.store.snapshot()).left, 600000);
  await h.finish();
  assert.equal(h.store.state.mapResults.length, 0);
  assert.deepEqual(seriesOf(h.store.state), { a: 0, b: 0 });
  await h.store.sourceStatus('disconnected');
  assert.equal(totals(h.store.snapshot()), null);
  await h.feed(4);
  await h.feed(4);
  assert.equal(h.store.state.mapResults.length, 0);
});

test('FM Playing keeps updating both teams while Mods and client sums are incomplete', async t => {
  const h = harness(t);
  const missing = (left, right) => [player(1, 'left', left, null), player(2, 'right', right, null)];
  const first = await h.feed(3, missing(100, 250));
  assert.deepEqual(totals(first), { left: 100, right: 250 });
  assert.deepEqual(totals(await h.feed(3, members())), { left: 600000, right: 500000 });
  const gap = await h.feed(3, missing(420000, 530000), 101, { totalScore: { left: 425000, right: 540000 } });
  assert.deepEqual(totals(gap), { left: 635000, right: 540000 });
  assert.equal(gap.live.tosu.data.tourney.competitionScore.reason, null);
  assert.deepEqual(totals(await h.feed(3, missing(430000, 550000))), { left: 645000, right: 550000 });
  assert.deepEqual(totals(await h.feed(3, missing(430000, 550000), 101, { totalScore: { left: 0, right: 0 } })), { left: 0, right: 0 });
  assert.deepEqual(totals(await h.feed(3, [player(1, 'left', 450000), player(2, 'right', 560000)])), { left: 450000, right: 560000 });
  assert.deepEqual(totals(await h.feed(3, missing(460000, 570000))), { left: 460000, right: 570000 });
});

test('FM Playing Mods do not substitute for final evidence or carry over to a same-map replay', async t => {
  const h = harness(t);
  await h.prepare();
  const missing = [player(1, 'left', 400000, null), player(2, 'right', 500000)];
  assert.deepEqual(totals(await h.feed(3, missing)), { left: 600000, right: 500000 });
  await h.feed(4, missing);
  await h.feed(4, missing);
  assert.deepEqual(seriesOf(h.store.state), { a: 0, b: 0 });
  assert.deepEqual(totals(h.store.snapshot()), { left: null, right: 500000 });

  // Return to lobby and replay without EZ -> Playing must not inherit old EZ mods
  await h.feed(1, missing);
  assert.deepEqual(totals(await h.feed(3, missing)), { left: 400000, right: 500000 });
  await h.finish();
  assert.deepEqual(h.store.state.mapResults[0].finalScore, { a: 600000, b: 500000 });
  assert.equal(h.store.state.mapResults[0].winner, 'a');
});

test('FM waits for Mods; recovered data must stabilize before the compensated result can win', async t => {
  const h = harness(t);
  await h.prepare();
  const missing = [player(1, 'left', 400000, null), player(2, 'right', 500000)];
  await h.feed(4, missing);
  await h.feed(4, missing);
  assert.deepEqual(seriesOf(h.store.state), { a: 0, b: 0 });
  assert.equal(totals(h.store.snapshot()).left, null);
  assert.match(h.store.snapshot().live.note, /Mods/);

  await h.feed(4);
  assert.equal(h.store.state.mapResults.length, 0);
  await h.feed(4);
  assert.equal(h.store.state.mapResults[0].winner, 'a');
});

test('a Mods-only change resets the candidate even when client totals are unchanged', async t => {
  const h = harness(t);
  await h.prepare();
  await h.feed(4);
  const changed = [player(1, 'left', 400000, 'NF'), player(2, 'right', 500000)];
  await h.feed(4, changed);
  assert.equal(h.store.state.mapResults.length, 0);
  await h.feed(4, changed);
  assert.equal(h.store.state.mapResults[0].winner, 'b');
});

test('late changed scores/Mods retract the compensated win; manual record stays protected', async t => {
  for (const kind of ['score', 'mods']) {
    const h = harness(t);
    await h.prepare();
    await h.finish();
    const changed = kind === 'score'
      ? [player(1, 'left', 410000, 'EZ'), player(2, 'right', 500000)]
      : [player(1, 'left', 400000), player(2, 'right', 500000)];
    await h.feed(4, changed);
    assert.equal(h.store.state.mapResults.length, 0, kind);
    assert.deepEqual(seriesOf(h.store.state), { a: 0, b: 0 });

    await h.cmd('record-map-result', { entryId: entry().id, winner: 'b' });
    await h.feed(4);
    await h.feed(4);
    assert.deepEqual(seriesOf(h.store.state), { a: 0, b: 1 });
  }
});

test('the next NM map cannot inherit an FM multiplier', async t => {
  const h = harness(t);
  await h.prepare();
  await h.finish();
  await h.feed(1);
  await h.cmd('apply-pool-action', { entryId: entry(102, 'NM').id, action: 'pick', team: 'b' });
  await h.feed(1, members(), 102);
  await h.feed(3, members(), 102);
  assert.deepEqual(totals(h.store.snapshot()), { left: 400000, right: 500000 });
});

test('replay-last-map clears old scoring evidence and computes the new Mods independently', async t => {
  const h = harness(t);
  await h.prepare();
  await h.finish();
  const old = structuredClone(h.store.state.mapResults[0]);
  await h.cmd('replay-last-map');
  assert.equal(h.store.state.mapResults.length, 0);
  const changed = [player(1, 'left', 400000), player(2, 'right', 500000, 'EZ')];
  await h.feed(1, changed);
  await h.feed(3, changed);
  await h.feed(4, changed);
  await h.feed(4, changed);
  assert.deepEqual(h.store.state.mapResults[0].finalScore, { a: 400000, b: 750000 });
  assert.deepEqual(seriesOf(h.store.state), { a: 0, b: 1 });
  assert.deepEqual(old.scoreCalculation.totalScore, { left: 600000, right: 500000 });
});

test('4v4 FM with HD, HR and two NM per side follows room totals through missing NM Mods', async t => {
  const h = harness(t);
  const lineup = (step, nmMods) => ['left', 'right'].flatMap((side, index) =>
    ['HD', 'HR', ...nmMods].map((mods, slot) =>
      player(index * 4 + slot + 1, side, (slot + 1) * 100 * step + (index === 0 ? 200 : 100), mods)));
  const expectedTotals = step => ({ left: 1000 * step + 800, right: 1000 * step + 400 });
  await h.cmd('apply-pool-action', { entryId: entry().id, action: 'pick', team: 'a' });
  await h.feed(1, lineup(0, ['NM', 'NONE']));

  for (let step = 1; step <= 10; step++) {
    const room = { left: expectedTotals(step).left + 15, right: expectedTotals(step).right + 35 };
    const snapshot = await h.feed(3, lineup(step, ['', null]), 101, { totalScore: room });
    assert.deepEqual(totals(snapshot), room);
    assert.equal(snapshot.live.tosu.data.tourney.competitionScore.reason, null);
  }

  const final = lineup(11, ['NM', 'NONE']);
  await h.feed(4, final);
  await h.feed(4, final);
  assert.deepEqual(h.store.state.mapResults[0].finalScore, { a: expectedTotals(11).left, b: expectedTotals(11).right });
  assert.deepEqual(seriesOf(h.store.state), { a: 1, b: 0 });
});

test('live-20261220 #9: FM auto-awards when a non-EZ or single-EZ player leaves early before Ranking, while rejecting ambiguous departures', async t => {
  // 1) Non-EZ player departs right before Ranking (matches Match 2 FM1)
  const h1 = harness(t);
  const full = [
    player(1, 'left', 500000, 'HDNF'),
    player(2, 'left', 400000, 'HRNF'),
    player(3, 'right', 600000, 'HDHRNF'),
    player(4, 'right', 535855, 'HDNFv2'),
  ];
  await h1.cmd('apply-pool-action', { entryId: entry().id, action: 'pick', team: 'b' });
  await h1.feed(1, full);
  await h1.feed(3, full);
  const afterNonEzExit = [player(1, 'left', 500000, 'HDNF'), player(2, 'left', 400000, 'HRNF'), player(3, 'right', 600000, 'HDHRNF')];
  await h1.feed(4, afterNonEzExit, 101, { totalScore: { left: 900000, right: 1135855 } });
  await h1.feed(4, afterNonEzExit, 101, { totalScore: { left: 900000, right: 1135855 } });
  assert.deepEqual(h1.store.state.mapResults[0]?.finalScore, { a: 900000, b: 1135855 });
  assert.equal(h1.store.state.mapResults[0]?.winner, 'b');

  // 2) Single EZ player departs right before Ranking -> exact delta receives EZ multiplier
  const h2 = harness(t);
  const withEz = [
    player(1, 'left', 400000, 'HDEZNF'),
    player(2, 'left', 400000, 'HRNF'),
    player(3, 'right', 900000, 'HDNF'),
  ];
  await h2.cmd('apply-pool-action', { entryId: entry().id, action: 'pick', team: 'a' });
  await h2.feed(1, withEz);
  await h2.feed(3, withEz);
  const afterEzExit = [player(2, 'left', 400000, 'HRNF'), player(3, 'right', 900000, 'HDNF')];
  await h2.feed(4, afterEzExit, 101, { totalScore: { left: 800000, right: 900000 } });
  await h2.feed(4, afterEzExit, 101, { totalScore: { left: 800000, right: 900000 } });
  assert.deepEqual(h2.store.state.mapResults[0]?.finalScore, { a: 1000000, b: 900000 });
  assert.equal(h2.store.state.mapResults[0]?.winner, 'a');

  // 3) Two players depart on the same side when one had EZ -> ambiguous split, must reject
  const h3 = harness(t);
  const twoDepart = [
    player(1, 'left', 300000, 'EZNF'),
    player(2, 'left', 300000, 'NF'),
    player(3, 'left', 300000, 'HDNF'),
    player(4, 'right', 800000, 'HDNF'),
  ];
  await h3.cmd('apply-pool-action', { entryId: entry().id, action: 'pick', team: 'a' });
  await h3.feed(1, twoDepart);
  await h3.feed(3, twoDepart);
  const onlyOneLeft = [player(3, 'left', 300000, 'HDNF'), player(4, 'right', 800000, 'HDNF')];
  await h3.feed(4, onlyOneLeft, 101, { totalScore: { left: 900000, right: 800000 } });
  await h3.feed(4, onlyOneLeft, 101, { totalScore: { left: 900000, right: 800000 } });
  assert.equal(h3.store.state.mapResults.length, 0);
  assert.equal(totals(h3.store.snapshot()).left, null);
});
