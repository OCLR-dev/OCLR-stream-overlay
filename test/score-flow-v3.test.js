import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { newSession, transition, seriesOf } from '../server/session/model.js';
import { validSeries, mapsPlayedOf } from '../server/session/rules.js';
import { currentPoolEntry, playingLayout } from '../src/playing-layout.js';
import { SessionStore } from '../server/session/store.js';

const cmd = (s, type, payload = {}) => transition(s, { id: randomUUID(), version: s.version, type, payload });

const pool = [
  { id: 'nm1', label: 'NM1', mod: 'NM', beatmapId: 101, title: 'Map NM1' },
  { id: 'nm2', label: 'NM2', mod: 'NM', beatmapId: 102, title: 'Map NM2' },
  { id: 'hd1', label: 'HD1', mod: 'HD', beatmapId: 103, title: 'Map HD1' },
  { id: 'hd2', label: 'HD2', mod: 'HD', beatmapId: 104, title: 'Map HD2' },
  { id: 'hr1', label: 'HR1', mod: 'HR', beatmapId: 105, title: 'Map HR1' },
  { id: 'fm1', label: 'FM1', mod: 'FM', beatmapId: 106, title: 'Map FM1' },
  { id: 'tb1', label: 'TB1', mod: 'TB', beatmapId: 107, title: 'Map TB1' },
];

function setup(stage = 'group', entries = pool) {
  return cmd(newSession(), 'setup', {
    title: 'OCLR S11 v3',
    stage,
    mode: '4v4',
    source: '4x3',
    teams: { a: { name: 'Red', roster: [] }, b: { name: 'Blue', roster: [] } },
    pool: entries,
  });
}

function storeHarness(t, state = setup()) {
  const store = new SessionStore({ state });
  t.after(() => store.close());
  let now = 1000;
  return {
    store,
    get s() { return store.state; },
    cmd: (type, payload = {}) => store.command({ id: randomUUID(), version: store.state.version, type, payload }),
    feed(mapId, ipcState = 1, { left = 900000, right = 800000, scoreVisible = true, leftName = 'Red', rightName = 'Blue', players, objects } = {}, step = 500) {
      now += step;
      const roster = players ?? [
        { side: 'left', osuId: 1, score: left, mods: 'NF' },
        { side: 'right', osuId: 2, score: right, mods: 'NF' },
      ];
      return store.frame({
        beatmap: { id: mapId, title: `Map ${mapId}`, stats: { objects: { total: objects } } },
        tourney: {
          ipcState,
          scoreVisible,
          teams: { left: leftName, right: rightName },
          totalScore: { left, right },
          players: roster,
        },
      }, now);
    },
  };
}

test('set-series supports direct {a,b} and {team,delta}, clamps without reason, never mutates mapResults, and only clears winnerConfirmed', () => {
  let s = setup('group');
  s = cmd(s, 'record-map-result', { entryId: 'nm1', winner: 'a', finalScore: { a: 900, b: 800 } });
  const resultsBefore = structuredClone(s.mapResults);

  // Delta mode + clamping to [0, target] (group target = 6)
  s = cmd(s, 'set-series', { team: 'a', delta: 10 });
  assert.deepEqual(s.series, { a: 6, b: 0 });
  s = cmd(s, 'set-series', { team: 'b', delta: -3 });
  assert.deepEqual(s.series, { a: 6, b: 0 });
  assert.deepEqual(s.mapResults, resultsBefore);

  // Confirm winner
  s = cmd(s, 'winner', { team: 'a' });
  assert.equal(s.winner, 'a');
  assert.equal(s.winnerConfirmed, true);
  assert.equal(s.scene, 'victory');

  // Lowering score below target cancels winnerConfirmed without modifying mapResults or forcing scene change
  s = cmd(s, 'set-series', { a: 5, b: 2 });
  assert.deepEqual(s.series, { a: 5, b: 2 });
  assert.equal(s.winnerConfirmed, false);
  assert.equal(s.winner, null);
  assert.equal(s.scene, 'victory');
  assert.deepEqual(s.mapResults, resultsBefore);

  // Out-of-bounds {a,b} clamps cleanly
  s = cmd(s, 'set-series', { a: 99, b: -5 });
  assert.deepEqual(s.series, { a: 6, b: 0 });
});

test('winner supports force:true for early forfeit without reaching target', () => {
  let s = setup('group');
  s = cmd(s, 'set-series', { a: 2, b: 1 });
  assert.throws(() => cmd(s, 'winner', { team: 'a' }), /尚未达到/);
  s = cmd(s, 'winner', { team: 'a', force: true });
  assert.equal(s.winner, 'a');
  assert.equal(s.winnerConfirmed, true);
  assert.equal(s.scene, 'victory');
  assert.ok(s.history.at(-1).changes?.some(c => c.type === 'WinnerConfirmed'));
});

test('pause records pauseTeam for tactical pauses and clears pauseTeam on other kinds and resume', () => {
  let s = setup();
  s = cmd(s, 'display', { scene: 'mappool' });
  s = cmd(s, 'pause', { kind: 'tactical', team: 'b' });
  assert.equal(s.paused, true);
  assert.equal(s.scene, 'pause');
  assert.equal(s.pauseType, 'tactical');
  assert.equal(s.pauseTeam, 'b');

  s = cmd(s, 'pause', { kind: 'technical', team: 'a' });
  assert.equal(s.pauseType, 'technical');
  assert.equal(s.pauseTeam, null);

  s = cmd(s, 'pause', { kind: 'tactical', team: 'a' });
  assert.equal(s.pauseTeam, 'a');
  s = cmd(s, 'resume');
  assert.equal(s.paused, false);
  assert.equal(s.scene, 'mappool');
  assert.equal(s.pauseTeam, null);
});

test('apply-pool-action auto-clears mutually exclusive marks, set-ban-slot and skip-ban work without blocking', () => {
  let s = setup();
  s = cmd(s, 'set-roll', { a: 90, b: 10, banFirst: 'a', pickFirst: 'b' });
  assert.deepEqual(s.bpCursor.current, { kind: 'ban', team: 'a', slot: 0 });

  // Ban HD1 for team A
  s = cmd(s, 'apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  assert.equal(s.bans.a[0], 'hd1');
  assert.deepEqual(s.bpCursor.current, { kind: 'ban', team: 'b', slot: 0 });

  // Same-mod HD double-ban by team A rejected
  assert.throws(() => cmd(s, 'apply-pool-action', { entryId: 'hd2', action: 'ban', team: 'a' }), /重复 Ban/);

  // Re-marking HD1 as team B Pick clears team A's Ban automatically
  s = cmd(s, 'apply-pool-action', { entryId: 'hd1', action: 'pick', team: 'b' });
  assert.equal(s.bans.a[0], null);
  assert.equal(s.picks.hd1.team, 'b');
  assert.equal(s.activePick.entryId, 'hd1');

  // Re-marking HD1 back to team B Ban clears Pick and activePick
  s = cmd(s, 'set-ban-slot', { team: 'b', slot: 0, entryId: 'hd1' });
  assert.equal(s.bans.b[0], 'hd1');
  assert.equal(s.picks.hd1, undefined);
  assert.equal(s.activePick, null);

  // Clear action removes Ban
  s = cmd(s, 'apply-pool-action', { entryId: 'hd1', action: 'clear' });
  assert.equal(s.bans.b[0], null);

  // skip-ban marks emptyBan without requiring reason
  s = cmd(s, 'skip-ban', { team: 'a', slot: 1 });
  assert.equal(s.emptyBans.a[1], true);
  assert.equal(s.bans.a[1], null);
});

test('record-map-result, update-map-result, delete-map-result, same-map overwrite and replay-last-map manage score and EX atomically', () => {
  let s = setup();
  s = cmd(s, 'set-roll', { a: 80, b: 20, banFirst: 'a', pickFirst: 'a' });
  s = cmd(s, 'apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  s = cmd(s, 'apply-pool-action', { entryId: 'hr1', action: 'ban', team: 'b' });
  s = cmd(s, 'apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'a' });
  assert.equal(s.bpCursor.current, null);

  // Enable EX anytime on non-TB
  s = cmd(s, 'set-ex', { team: 'a' });
  assert.equal(s.ex.team, 'a');
  assert.deepEqual(s.ex.remaining, { a: 2, b: 2 });

  // Record NM1 -> +1 score, -1 EX, counted: true, exDeducted: 'a'
  s = cmd(s, 'record-map-result', { entryId: 'nm1', winner: 'a', finalScore: { a: 900, b: 800 } });
  assert.deepEqual(s.series, { a: 1, b: 0 });
  assert.deepEqual(s.ex.remaining, { a: 1, b: 2 });
  assert.equal(s.mapResults.length, 1);
  assert.equal(s.mapResults[0].counted, true);
  assert.equal(s.mapResults[0].exDeducted, 'a');
  assert.equal(s.mapResults[0].pickedBy, 'a');

  // Same-map replay overwrite (without clicking replay-last-map): rolls back old score & EX before recording new
  s = cmd(s, 'record-map-result', { entryId: 'nm1', winner: 'b', finalScore: { a: 700, b: 950 } });
  assert.equal(s.mapResults.length, 1);
  assert.deepEqual(s.series, { a: 0, b: 1 });
  assert.deepEqual(s.ex.remaining, { a: 1, b: 2 });
  assert.equal(s.mapResults[0].winner, 'b');

  // update-map-result flips counted winner and adjusts series automatically
  s = cmd(s, 'update-map-result', { id: s.mapResults[0].id, winner: 'a' });
  assert.deepEqual(s.series, { a: 1, b: 0 });
  assert.equal(s.mapResults[0].winner, 'a');

  // replay-last-map removes last result, refunds score & EX, restores ex.team & activePick, keeps picks, does not advance bpCursor
  const cursorBeforeReplay = structuredClone(s.bpCursor);
  s = cmd(s, 'replay-last-map');
  assert.equal(s.mapResults.length, 0);
  assert.deepEqual(s.series, { a: 0, b: 0 });
  assert.deepEqual(s.ex.remaining, { a: 2, b: 2 });
  assert.equal(s.ex.team, 'a');
  assert.equal(s.activePick.entryId, 'nm1');
  assert.equal(s.activePick.team, 'a');
  assert.equal(s.activePick.started, false);
  assert.equal(s.picks.nm1.team, 'a');
  assert.equal(s.bpCursor.current, null);
  assert.deepEqual(s.bpCursor.queue[0], cursorBeforeReplay.current);

  // Re-record and delete-map-result refunds score & EX
  s = cmd(s, 'record-map-result', { entryId: 'nm1', winner: 'a' });
  assert.deepEqual(s.series, { a: 1, b: 0 });
  assert.deepEqual(s.ex.remaining, { a: 1, b: 2 });
  s = cmd(s, 'delete-map-result', { id: s.mapResults[0].id });
  assert.equal(s.mapResults.length, 0);
  assert.deepEqual(s.series, { a: 0, b: 0 });
  assert.deepEqual(s.ex.remaining, { a: 2, b: 2 });
});

test('missing Pick still auto-awards with pickedBy:null; out-of-pool map is skipped when pool is non-empty; empty pool auto-awards directly', async t => {
  // 1) Pool loaded, forgot to mark Pick -> auto-awards with pickedBy: null
  const h = storeHarness(t);
  await h.feed(101, 1);
  await h.feed(101, 3);
  await h.feed(101, 4, { left: 900000, right: 800000 });
  await h.feed(101, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
  assert.equal(h.s.mapResults.length, 1);
  assert.equal(h.s.mapResults[0].entryId, 'nm1');
  assert.equal(h.s.mapResults[0].pickedBy, null);
  assert.equal(h.s.mapResults[0].source, 'tosu');

  // 2) Pool loaded, out-of-pool map (e.g. forgot Warm-up) -> skipped!
  await h.feed(999999, 1);
  await h.feed(999999, 3);
  await h.feed(999999, 4, { left: 900000, right: 800000 });
  await h.feed(999999, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
  assert.equal(h.s.mapResults.length, 1);

  // 3) Empty pool -> auto-awards directly with entryId: null
  const empty = storeHarness(t, setup('group', []));
  await empty.feed(555555, 1);
  await empty.feed(555555, 3);
  await empty.feed(555555, 4, { left: 700000, right: 950000 });
  await empty.feed(555555, 4, { left: 700000, right: 950000 });
  assert.deepEqual(empty.s.series, { a: 0, b: 1 });
  assert.equal(empty.s.mapResults.length, 1);
  assert.equal(empty.s.mapResults[0].entryId, null);
  assert.equal(empty.s.mapResults[0].beatmapId, 555555);
  assert.equal(empty.s.mapResults[0].pickedBy, null);
});

test('lobby map switch before Playing auto-replaces unstarted activePick & picks and clears EX', async t => {
  const h = storeHarness(t);
  await h.cmd('set-roll', { a: 80, b: 20, banFirst: 'a', pickFirst: 'b' });
  await h.cmd('apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  await h.cmd('apply-pool-action', { entryId: 'hr1', action: 'ban', team: 'b' });
  await h.feed(999, 1); // baseline
  await h.feed(101, 1);
  await h.feed(101, 1);
  assert.equal(h.s.activePick.entryId, 'nm1');
  assert.equal(h.s.activePick.team, 'b');
  assert.equal(h.s.picks.nm1.team, 'b');

  await h.cmd('set-ex', { team: 'a' });
  assert.equal(h.s.ex.team, 'a');

  // Switch map in lobby before Playing -> auto-replaces activePick & picks, clears EX
  await h.feed(102, 1);
  assert.equal(h.s.ex.team, null, 'switching to a different beatmapId clears EX immediately');
  await h.feed(102, 1);
  assert.equal(h.s.activePick.entryId, 'nm2');
  assert.equal(h.s.activePick.team, 'b');
  assert.equal(h.s.picks.nm1, undefined);
  assert.equal(h.s.picks.nm2.team, 'b');
});

test('mid-game abort resets memory run, preserves EX, and zero-action restart auto-awards once', async t => {
  const h = storeHarness(t);
  await h.cmd('apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'a' });
  await h.cmd('set-ex', { team: 'a' });
  await h.cmd('setting', { field: 'mode', value: '3v3' }); // keep simple 2-player frame test for EX flag retention

  await h.feed(101, 1);
  await h.feed(101, 3);
  assert.equal(h.s.activePick.started, true);
  assert.equal(h.s.ex.team, 'a');

  // Abort back to Idle without Ranking -> resets memory run, preserves ex.team
  await h.feed(101, 1);
  assert.equal(h.s.ex.team, 'a');
  assert.equal(h.store.automation.activeRun, null);

  // Stale Ranking after abort must NOT award
  await h.feed(101, 4, { left: 900000, right: 800000 });
  await h.feed(101, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h.s.series, { a: 0, b: 0 });

  // Zero-action restart (Idle -> Playing -> Ranking) awards cleanly
  await h.feed(101, 1);
  await h.cmd('set-ex', { team: 'a' });
  await h.feed(101, 3);
  await h.feed(101, 4, { left: 900000, right: 800000 });
  await h.feed(101, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
  assert.deepEqual(h.s.ex.remaining, { a: 1, b: 2 });

  // Leaving Ranking resets ex.team = null
  await h.feed(101, 1);
  assert.equal(h.s.ex.team, null);
});

test('late positive client score change on same Ranking auto-retracts score, mapResult and EX without blocking', async t => {
  const h = storeHarness(t);
  await h.cmd('setting', { field: 'mode', value: '3v3' });
  await h.cmd('apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'a' });
  await h.cmd('set-ex', { team: 'a' });

  await h.feed(101, 1);
  await h.feed(101, 3);
  await h.feed(101, 4, { left: 900000, right: 800000 });
  await h.feed(101, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
  assert.equal(h.s.mapResults.length, 1);
  assert.deepEqual(h.s.ex.remaining, { a: 1, b: 2 });

  // Display cleanup (scoreVisible: false, 0:0, unchanged client scores) does NOT retract
  await h.feed(101, 4, {
    left: 0, right: 0, scoreVisible: false,
    players: [{ side: 'left', osuId: 1, score: 900000, mods: 'NF' }, { side: 'right', osuId: 2, score: 800000, mods: 'NF' }],
  });
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
  assert.equal(h.s.mapResults.length, 1);

  // Genuine new positive client score change auto-retracts score, mapResult & EX with non-blocking note
  await h.feed(101, 4, {
    left: 0, right: 0, scoreVisible: false,
    players: [{ side: 'left', osuId: 1, score: 950000, mods: 'NF' }, { side: 'right', osuId: 2, score: 800000, mods: 'NF' }],
  });
  assert.deepEqual(h.s.series, { a: 0, b: 0 });
  assert.equal(h.s.mapResults.length, 0);
  assert.deepEqual(h.s.ex.remaining, { a: 2, b: 2 });
  assert.match(h.store.live.note, /撤回/);

  // Non-blocking: leaving Ranking still works and next map still auto-awards
  await h.feed(101, 1);
  assert.equal(h.s.scene, 'mappool');
  await h.feed(102, 1);
  await h.feed(102, 3);
  await h.feed(102, 4, { left: 700000, right: 850000 });
  await h.feed(102, 4, { left: 700000, right: 850000 });
  assert.deepEqual(h.s.series, { a: 0, b: 1 });
});

test('skipNextAutoAward skips auto-award once and resets when leaving Ranking', async t => {
  const h = storeHarness(t);
  await h.cmd('set-skip-auto-award', { skip: true });
  assert.equal(h.s.skipNextAutoAward, true);

  await h.feed(101, 1);
  await h.feed(101, 3);
  await h.feed(101, 4, { left: 900000, right: 800000 });
  await h.feed(101, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h.s.series, { a: 0, b: 0 });
  assert.equal(h.s.mapResults.length, 0);

  // Leaving Ranking auto-resets skipNextAutoAward to false
  await h.feed(101, 1);
  assert.equal(h.s.skipNextAutoAward, false);

  // Next map auto-awards normally
  await h.feed(102, 1);
  await h.feed(102, 3);
  await h.feed(102, 4, { left: 900000, right: 800000 });
  await h.feed(102, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
});

test('replay-last-map while at Ranking preserves restored activePick and EX when returning to lobby', async t => {
  const h = storeHarness(t);
  await h.cmd('setting', { field: 'mode', value: '3v3' });
  await h.cmd('set-roll', { a: 80, b: 20, banFirst: 'a', pickFirst: 'a' });
  await h.cmd('apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  await h.cmd('apply-pool-action', { entryId: 'hr1', action: 'ban', team: 'b' });
  await h.cmd('apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'a' });
  await h.cmd('set-ex', { team: 'a' });

  await h.feed(101, 1);
  await h.feed(101, 3);
  await h.feed(101, 4, { left: 900000, right: 800000 });
  await h.feed(101, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
  assert.deepEqual(h.s.ex.remaining, { a: 1, b: 2 });

  // Operator clicks replay-last-map while still on Ranking
  await h.cmd('replay-last-map');
  assert.deepEqual(h.s.series, { a: 0, b: 0 });
  assert.deepEqual(h.s.ex.remaining, { a: 2, b: 2 });
  assert.equal(h.s.ex.team, 'a');
  assert.equal(h.s.activePick.entryId, 'nm1');
  assert.equal(h.s.bpCursor.current, null);

  // Room leaves Ranking -> Idle to restart the same map: restored EX & activePick stay intact!
  await h.feed(101, 1);
  assert.equal(h.s.ex.team, 'a');
  assert.equal(h.s.activePick.entryId, 'nm1');
  assert.equal(h.s.bpCursor.current, null);

  // Replay finishes -> awards once, deducts EX once, then leaving Ranking advances bpCursor to team B's Pick
  await h.feed(101, 3);
  await h.feed(101, 4, { left: 700000, right: 950000 });
  await h.feed(101, 4, { left: 700000, right: 950000 });
  assert.deepEqual(h.s.series, { a: 0, b: 1 });
  assert.deepEqual(h.s.ex.remaining, { a: 1, b: 2 });
  await h.feed(101, 1);
  assert.equal(h.s.ex.team, null);
  assert.deepEqual(h.s.bpCursor.current, { kind: 'pick', team: 'b', slot: null, ordinal: 1 });
});

test('P0.1: manual record-map-result, set-series, and partial update-map-result during Ranking are protected while next map still auto-awards', async t => {
  // 1) Manual record-map-result after first Ranking frame is not overwritten by subsequent stable frames
  const h1 = storeHarness(t);
  await h1.feed(101, 1);
  await h1.feed(101, 3);
  await h1.feed(101, 4, { left: 900000, right: 800000 });
  await h1.cmd('record-map-result', { entryId: 'nm1', winner: 'b', finalScore: { a: 700000, b: 950000 } });
  await h1.feed(101, 4, { left: 900000, right: 800000 });
  await h1.feed(101, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h1.s.series, { a: 0, b: 1 });
  assert.equal(h1.s.mapResults.length, 1);
  assert.equal(h1.s.mapResults[0].winner, 'b');
  assert.equal(h1.s.mapResults[0].source, 'manual');

  // Next map still auto-awards cleanly
  await h1.feed(101, 1);
  await h1.feed(102, 1);
  await h1.feed(102, 3);
  await h1.feed(102, 4, { left: 900000, right: 800000 });
  await h1.feed(102, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h1.s.series, { a: 1, b: 1 });

  // 2) Manual set-series during Ranking does not double-count, while set-series during Playing still allows auto-award
  const h2 = storeHarness(t);
  await h2.feed(101, 1);
  await h2.feed(101, 3);
  await h2.cmd('set-series', { a: 1, b: 0 }); // during Playing -> does NOT block map 101 Ranking
  await h2.feed(101, 4, { left: 900000, right: 800000 });
  await h2.feed(101, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h2.s.series, { a: 2, b: 0 });

  await h2.feed(101, 1);
  await h2.feed(102, 1);
  await h2.feed(102, 3);
  await h2.feed(102, 4, { left: 900000, right: 800000 });
  await h2.cmd('set-series', { a: 3, b: 0 }); // during Ranking -> suppresses current run auto-award
  await h2.feed(102, 4, { left: 900000, right: 800000 });
  await h2.feed(102, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h2.s.series, { a: 3, b: 0 });

  // 3) Editing only finalScore or pickedBy on an auto-awarded result marks source:'manual' and protects against late retraction
  const h3 = storeHarness(t);
  await h3.feed(101, 1);
  await h3.feed(101, 3);
  await h3.feed(101, 4, { left: 900000, right: 800000 });
  await h3.feed(101, 4, { left: 900000, right: 800000 });
  assert.equal(h3.s.mapResults[0].source, 'tosu');
  await h3.cmd('update-map-result', { id: h3.s.mapResults[0].id, finalScore: { a: 910000, b: 800000 }, pickedBy: 'a' });
  assert.equal(h3.s.mapResults[0].source, 'manual');
  await h3.feed(101, 4, { left: 950000, right: 800000 });
  assert.equal(h3.s.mapResults.length, 1);
  assert.deepEqual(h3.s.series, { a: 1, b: 0 });
  assert.deepEqual(h3.s.mapResults[0].finalScore, { a: 910000, b: 800000 });
  assert.equal(h3.s.mapResults[0].pickedBy, 'a');
});

test('P0.2: FM auto-award on duplicate beatmapId slot is not retracted by an identical next Ranking frame', async t => {
  const dupPool = [
    { id: 'nm1', label: 'NM1', mod: 'NM', beatmapId: 101, title: 'Shared Map' },
    { id: 'fm1', label: 'FM1', mod: 'FM', beatmapId: 101, title: 'Shared Map' },
  ];
  const h = storeHarness(t, setup('group', dupPool));
  await h.cmd('apply-pool-action', { entryId: 'fm1', action: 'pick', team: 'a' });
  const players = [
    { side: 'left', osuId: 1, score: 400000, mods: 'NFEZ' },
    { side: 'right', osuId: 2, score: 500000, mods: 'NF' },
  ];
  await h.feed(101, 1, { left: 400000, right: 500000, players });
  await h.feed(101, 3, { left: 400000, right: 500000, players });
  await h.feed(101, 4, { left: 400000, right: 500000, players });
  await h.feed(101, 4, { left: 400000, right: 500000, players });
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
  assert.equal(h.s.activePick, null);
  assert.deepEqual(h.s.mapResults[0].finalScore, { a: 600000, b: 500000 });

  // Identical next Ranking frame must NOT retract!
  const snap = await h.feed(101, 4, { left: 400000, right: 500000, players });
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
  assert.equal(h.s.mapResults.length, 1);
  assert.deepEqual(snap.live.tosu.data.tourney.competitionScore.totalScore, { left: 600000, right: 500000 });
});

test('P0.3, P0.4, P0.5, P0.6: fixed_maps draw overwrite/overflow, counted accuracy at target cap, and race-to-target clamping', () => {
  // P0.3 & P0.4: fixed_maps (count: 3, count_as_draw)
  let ex = cmd(newSession(), 'import-streaming', {
    title: 'Showmatch',
    stage: 'exhibition',
    mode: '1v1',
    source: '4x3',
    teams: { a: { name: 'Red', roster: [] }, b: { name: 'Blue', roster: [] } },
    pool,
    exhibition: {
      roundName: 'Showmatch',
      series: { type: 'fixed_maps', count: 3, allowDraw: true },
      tiedMapPolicy: 'count_as_draw',
      autoResults: false,
    },
  });
  ex = cmd(ex, 'record-map-result', { entryId: 'nm1', winner: 'a' });
  ex = cmd(ex, 'record-map-result', { entryId: 'nm2', winner: 'b' });
  ex = cmd(ex, 'record-map-result', { entryId: 'hd1', winner: null });
  assert.deepEqual(ex.series, { a: 1, b: 1 });
  assert.equal(mapsPlayedOf(ex), 3);

  // P0.3: overwriting draw hd1 with A win must add A's point -> 2:1 (3 played)
  ex = cmd(ex, 'record-map-result', { entryId: 'hd1', winner: 'a' });
  assert.deepEqual(ex.series, { a: 2, b: 1 });
  assert.equal(ex.mapResults.find(r => r.entryId === 'hd1').counted, true);
  assert.equal(mapsPlayedOf(ex), 3);

  // P0.4: appending uncounted win at 2:1, then updating it to draw must reject instead of exceeding 3 maps
  ex = cmd(ex, 'record-map-result', { entryId: 'hd2', winner: 'a' });
  const extra = ex.mapResults.find(r => r.entryId === 'hd2');
  assert.equal(extra.counted, false);
  assert.throws(() => cmd(ex, 'update-map-result', { id: extra.id, winner: null }), /固定图数上限/);
  assert.equal(mapsPlayedOf(ex), 3);

  // P0.5: flipping counted A win to B when B is already at target sets counted:false so delete does not decrement B
  let reg = setup('group');
  reg = cmd(reg, 'record-map-result', { entryId: 'nm1', winner: 'a' });
  const rId = reg.mapResults[0].id;
  reg = cmd(reg, 'set-series', { a: 2, b: 6 });
  reg = cmd(reg, 'update-map-result', { id: rId, winner: 'b' });
  assert.deepEqual(reg.series, { a: 1, b: 6 });
  assert.equal(reg.mapResults[0].counted, false);
  reg = cmd(reg, 'delete-map-result', { id: rId });
  assert.deepEqual(reg.series, { a: 1, b: 6 });

  // P0.6: first_to & regular race-to-target never save both sides at target
  let ft = cmd(newSession(), 'import-streaming', {
    title: 'FT3',
    stage: 'exhibition',
    mode: '1v1',
    source: '4x3',
    teams: { a: { name: 'Red', roster: [] }, b: { name: 'Blue', roster: [] } },
    pool,
    exhibition: {
      roundName: 'FT3',
      series: { type: 'first_to', wins: 3 },
      tiedMapPolicy: 'require_replay',
      autoResults: false,
    },
  });
  ft = cmd(ft, 'set-series', { a: 3, b: 3 });
  assert.deepEqual(ft.series, { a: 2, b: 2 });
  assert.equal(validSeries(ft), true);
  ft = cmd(ft, 'set-series', { a: 3, b: 2 });
  ft = cmd(ft, 'set-series', { team: 'b', delta: 1 });
  assert.deepEqual(ft.series, { a: 3, b: 2 });
  ft = cmd(ft, 'set-series', { a: 2, b: 3 });
  ft = cmd(ft, 'set-series', { team: 'a', delta: 1 });
  assert.deepEqual(ft.series, { a: 2, b: 3 });

  let bo11 = cmd(setup('group'), 'set-series', { a: 6, b: 6 });
  assert.deepEqual(bo11.series, { a: 5, b: 5 });
  assert.equal(validSeries(bo11), true);
});

test('P0.7: map change during Playing does not reuse previous map Ready evidence to fabricate auto-award', async t => {
  const h = storeHarness(t);
  await h.feed(101, 1); // Ready A
  await h.feed(101, 3); // Playing A
  await h.feed(102, 3); // Playing B (no Ready B!)
  await h.feed(102, 4, { left: 900000, right: 800000 });
  await h.feed(102, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h.s.series, { a: 0, b: 0 });
  assert.equal(h.s.mapResults.length, 0);
});

test('P1.1: Ranking room-return preserves next map activePick and EX prepared during Ranking', async t => {
  const h = storeHarness(t);
  await h.cmd('setting', { field: 'mode', value: '3v3' });
  await h.cmd('set-roll', { a: 80, b: 20, banFirst: 'a', pickFirst: 'a' });
  await h.cmd('apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  await h.cmd('apply-pool-action', { entryId: 'hr1', action: 'ban', team: 'b' });
  await h.cmd('apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'a' });
  await h.cmd('set-ex', { team: 'a' });

  await h.feed(101, 1);
  await h.feed(101, 3);
  await h.feed(101, 4, { left: 900000, right: 800000 });
  await h.feed(101, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
  assert.equal(h.s.activePick, null);

  // While still on Ranking, operator prepares next map NM2 and enables EX for team B
  await h.cmd('apply-pool-action', { entryId: 'nm2', action: 'pick', team: 'b' });
  await h.cmd('set-ex', { team: 'b' });

  // Lobby switches to NM2 and leaves Ranking -> preserves new activePick, new EX, and suspended bpCursor
  await h.feed(102, 1);
  assert.equal(h.s.activePick?.entryId, 'nm2');
  assert.equal(h.s.activePick?.started, false);
  assert.equal(h.s.ex.team, 'b');
  assert.equal(h.s.bpCursor.current, null);
  assert.equal(h.s.scene, 'mappool');
});

test('P1.2: unrelated manual command during 400ms map debounce does not drop pending auto-BP', async t => {
  const h = storeHarness(t);
  await h.cmd('set-roll', { a: 80, b: 20, banFirst: 'a', pickFirst: 'a' });
  await h.cmd('apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  await h.cmd('apply-pool-action', { entryId: 'hr1', action: 'ban', team: 'b' });
  await h.feed(999, 1);
  await h.feed(101, 1, {}, 200); // first frame of map switch
  await h.cmd('ready', { team: 'a', ready: true }); // unrelated command
  await h.feed(101, 1, {}, 450); // completes 400ms debounce
  assert.equal(h.s.activePick?.entryId, 'nm1');
  assert.equal(h.s.picks.nm1?.source, 'room-map');
});

test('P1.3: replay-last-map only rewinds bpCursor when that result actually advanced it', () => {
  // 1) Pure manual record while bpCursor.current was already set
  let s = setup();
  s = cmd(s, 'set-roll', { a: 80, b: 20, banFirst: 'a', pickFirst: 'a' });
  s = cmd(s, 'apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  s = cmd(s, 'apply-pool-action', { entryId: 'hr1', action: 'ban', team: 'b' });
  const expectedCursor = structuredClone(s.bpCursor.current);
  s = cmd(s, 'record-map-result', { entryId: 'nm1', pickedBy: 'a', winner: 'a' });
  assert.deepEqual(s.bpCursor.current, expectedCursor);
  s = cmd(s, 'replay-last-map');
  assert.deepEqual(s.bpCursor.current, expectedCursor, 'must not clear cursor that was not advanced by this result');

  // 2) After result advanced cursor, manual set-bp-cursor override is preserved on replay-last-map
  let s2 = setup();
  s2 = cmd(s2, 'set-roll', { a: 80, b: 20, banFirst: 'a', pickFirst: 'a' });
  s2 = cmd(s2, 'apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  s2 = cmd(s2, 'apply-pool-action', { entryId: 'hr1', action: 'ban', team: 'b' });
  s2 = cmd(s2, 'apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'a' });
  s2 = cmd(s2, 'record-map-result', { entryId: 'nm1', winner: 'a' });
  const manualAction = { kind: 'ban', team: 'b', slot: 1 };
  s2 = cmd(s2, 'set-bp-cursor', { current: manualAction, queue: [] });
  s2 = cmd(s2, 'replay-last-map');
  assert.deepEqual(s2.bpCursor.current, manualAction);
});

test('P1.4: map change during Playing followed by abort to Ready does not trigger lobby pick replacement', async t => {
  const h = storeHarness(t);
  await h.cmd('apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'a' });
  await h.feed(101, 1);
  await h.feed(102, 3, {}, 500); // map B enters Playing directly
  await h.feed(102, 1, {}, 500); // abort back to Ready on map B
  await h.feed(102, 1, {}, 500);
  assert.equal(h.s.activePick?.entryId, 'nm1');
  assert.equal(h.s.picks.nm2, undefined);
});

test('P1.6: stale non-TB activePick cannot bypass TB no-EX guard or force EX OBS layout when live room is on TB', async t => {
  const h = storeHarness(t);
  await h.cmd('apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'a' });
  await h.feed(107, 1); // live room is on TB1 (beatmapId 107)
  await assert.rejects(h.cmd('set-ex', { team: 'a' }), /TB/);
  assert.equal(currentPoolEntry(h.s, 107)?.mod, 'TB');
  assert.equal(playingLayout(h.s.match.mode, 'a', currentPoolEntry(h.s, 107)?.mod === 'TB').ex, false);
});

test('P1.7: no-op set-series preserves forced forfeit winner while opponent reaching target clears it', () => {
  let s = setup('group');
  s = cmd(s, 'set-series', { a: 2, b: 1 });
  s = cmd(s, 'winner', { team: 'a', force: true });
  assert.equal(s.winnerConfirmed, true);
  assert.equal(s.winner, 'a');

  s = cmd(s, 'set-series', { a: 2, b: 1 });
  assert.equal(s.winnerConfirmed, true);
  assert.equal(s.winner, 'a');

  s = cmd(s, 'set-series', { a: 2, b: 6 });
  assert.equal(s.winnerConfirmed, false);
  assert.equal(s.winner, null);
});

for (const scenario of ['normal return', 'normal correction', 'EX NM', 'EX FM']) {
  test(`4v4 Ranking keeps the awarded rule after next-map EX changes: ${scenario}`, async t => {
    const ex = scenario.startsWith('EX');
    const fm = scenario === 'EX FM';
    const entryId = fm ? 'fm1' : 'nm1';
    const h = storeHarness(t, setup('group', pool.map(e => e.id === 'fm1' ? { ...e, beatmapId: 101 } : e)));
    const feed = (ipc, extra = 0) => h.feed(101, ipc, {
      objects: 6, left: 800 + extra, right: 400,
      players: Array.from({ length: 8 }, (_, ipcId) => ({
        ipcId, osuId: ipcId + 1, side: ipcId < 4 ? 'left' : 'right',
        mods: ipcId === 0 ? 'EZ' : 'NF', judgements: ipc === 4 ? 6 : 0,
        score: ipc === 4 ? (ipcId < 4 ? 200 : 100) + (ipcId === 0 ? extra : 0) : 0,
      })),
    });
    await h.cmd('apply-pool-action', { entryId, action: 'pick', team: 'a' });
    await feed(1);
    await feed(3);
    await feed(4);
    if (ex) await h.cmd('set-ex', { team: 'a' });
    await feed(4);
    await feed(4);
    const results = structuredClone(h.s.mapResults);
    assert.equal(results.length, 1);
    const left = ex ? (fm ? 700 : 600) : 800;
    const right = ex ? 300 : 400;
    assert.deepEqual(results[0].finalScore, { a: left, b: right });

    if (scenario === 'normal return') {
      await h.cmd('apply-pool-action', { entryId: 'nm2', action: 'pick', team: 'b' });
    }
    await h.cmd('set-ex', { team: ex ? null : 'b' });
    const checkRanking = () => {
      const score = h.store.snapshot().live.tosu.data.tourney.competitionScore;
      assert.equal(score.rule, ex ? 'ex-slots' : 'client');
      assert.deepEqual(score.totalScore, { left, right });
      assert.deepEqual(h.s.mapResults, results);
      assert.deepEqual(h.s.series, { a: 1, b: 0 });
      assert.deepEqual(h.s.ex.remaining, { a: ex ? 1 : 2, b: 2 });
    };
    checkRanking();
    await feed(4);
    checkRanking();
    if (scenario === 'normal return') {
      await h.feed(102, 1);
      assert.equal(h.s.ex.team, 'b');
      return;
    }
    await h.cmd('apply-pool-action', { entryId: fm ? 'nm1' : 'fm1', action: 'pick', team: 'b' });
    await feed(4);
    checkRanking();
    await feed(4, 20);
    assert.equal(h.s.mapResults.length, 0);
    assert.deepEqual(h.s.series, { a: 0, b: 0 });
    assert.deepEqual(h.s.ex.remaining, { a: 2, b: 2 });
    assert.match(h.store.live.note, /撤回/);
  });
}

test('live-20261220 #1: non-EX started activePick recovers activeRun after >5s tourney restart and auto-awards on Ranking', async t => {
  const h = storeHarness(t);
  await h.cmd('apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'a' });
  await h.feed(101, 1);
  await h.feed(101, 3, { left: 50000, right: 40000 });
  assert.equal(h.s.activePick?.started, true);

  // Simulate >5s osu!tourney restart gap (blank team frames / stale disconnect), returning mid-song at ipc=3
  await h.store.sourceStatus('disconnected');
  await h.feed(101, 3, { left: 800000, right: 700000 }, 15000);
  assert.ok(h.store.automation.activeRun, 'started non-EX activePick resumes activeRun');
  await h.feed(101, 4, { left: 2158306, right: 1853451 });
  await h.feed(101, 4, { left: 2158306, right: 1853451 });
  assert.deepEqual(h.s.series, { a: 1, b: 0 });
  assert.equal(h.s.mapResults.length, 1);
  assert.equal(h.s.mapResults[0].winner, 'a');

  // Mid-join without started activePick still refuses to backfill a win
  const mid = storeHarness(t);
  await mid.feed(102, 3, { left: 800000, right: 700000 });
  await mid.feed(102, 4, { left: 900000, right: 800000 });
  await mid.feed(102, 4, { left: 900000, right: 800000 });
  assert.deepEqual(mid.s.series, { a: 0, b: 0 });
  assert.equal(mid.s.mapResults.length, 0);
});

test('live-20261220 #5: early player exit before Ranking still auto-awards when room total matches observed Playing departure', async t => {
  const h = storeHarness(t);
  await h.cmd('apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'b' });
  const fullPlayers = [
    { side: 'left', osuId: 1, score: 317514, mods: 'DTNF' },
    { side: 'left', osuId: 2, score: 420728, mods: 'DTNF' },
    { side: 'left', osuId: 3, score: 530827, mods: 'DTNF' },
    { side: 'left', osuId: 4, score: 245201, mods: 'DTNF' },
    { side: 'right', osuId: 5, score: 717659, mods: 'DTNF' },
    { side: 'right', osuId: 6, score: 495668, mods: 'DTNF' },
    { side: 'right', osuId: 7, score: 349155, mods: 'DTNF' },
    { side: 'right', osuId: 8, score: 373471, mods: 'DTNF' },
  ];
  await h.feed(101, 1, { left: 0, right: 0, players: fullPlayers });
  await h.feed(101, 3, { left: 1514270, right: 1935953, players: fullPlayers });

  // Player #4 exits room right before Ranking (slot cleared to osuId:0) while room total keeps 4-player sum
  const afterExit = fullPlayers.map(p => (p.osuId === 4 ? { ...p, osuId: 0, score: 0 } : p));
  await h.feed(101, 3, { left: 1514510, right: 1935953, players: afterExit });
  await h.feed(101, 4, { left: 1514510, right: 1935953, players: afterExit });
  await h.feed(101, 4, { left: 1514510, right: 1935953, players: afterExit });
  assert.deepEqual(h.s.series, { a: 0, b: 1 });
  assert.equal(h.s.mapResults.length, 1);
  assert.deepEqual(h.s.mapResults[0].finalScore, { a: 1514510, b: 1935953 });
});

test('live-20261220 #7: map switch during Ranking triggers auto-BP on return, and custom rule manual Picks keep alternation synced', async t => {
  const { newCustomSession } = await import('../server/session/model.js');
  let s = newCustomSession();
  s = cmd(s, 'setting', { field: 'bestOf', value: 11 });
  s = cmd(s, 'setting', { field: 'banCount', value: 2 });
  s = cmd(s, 'setting', { field: 'pool', value: pool });
  s = cmd(s, 'set-bp-rule', { value: 'ban ban-first\nban other-ban\nalternate pick-first' });
  s = cmd(s, 'set-roll', { banFirst: 'a', pickFirst: 'a' });
  s = cmd(s, 'apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  s = cmd(s, 'apply-pool-action', { entryId: 'hr1', action: 'ban', team: 'b' });
  assert.deepEqual(s.bpCursor.current, { kind: 'pick', team: 'a', slot: null });
  assert.equal(s.bpCursor.repeatTeam, 'b');

  // Cross-team manual Pick (Blue instead of Red) in mode:'rule' must clear current and flip repeatTeam to Red
  s = cmd(s, 'apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'b' });
  assert.equal(s.bpCursor.current, null);
  assert.equal(s.bpCursor.repeatTeam, 'a');
  s = cmd(s, 'record-map-result', { entryId: 'nm1', winner: 'b' });
  assert.deepEqual(s.bpCursor.current, { kind: 'pick', team: 'a', slot: null });
  assert.equal(s.bpCursor.repeatTeam, 'b');

  // Map switch happening while still in Ranking (ipc=4) triggers auto-BP once room returns to ipc=1
  const h = storeHarness(t, s);
  await h.cmd('apply-pool-action', { entryId: 'nm2', action: 'pick', team: 'a' });
  await h.feed(102, 1);
  await h.feed(102, 3);
  await h.feed(102, 4, { left: 900000, right: 800000 });
  await h.feed(102, 4, { left: 900000, right: 800000 });
  assert.deepEqual(h.s.series, { a: 1, b: 1 });
  // Referee runs !mp map 104 while still in Ranking
  await h.feed(104, 4, { left: 0, right: 0, scoreVisible: false });
  // Room leaves Ranking -> Ready on map 104
  await h.feed(104, 1, { left: 0, right: 0, scoreVisible: false });
  await h.feed(104, 1, { left: 0, right: 0, scoreVisible: false });
  assert.equal(h.s.activePick?.entryId, 'hd2');
  assert.equal(h.s.activePick?.team, 'b');
  assert.equal(h.s.picks.hd2?.source, 'room-map');
});
