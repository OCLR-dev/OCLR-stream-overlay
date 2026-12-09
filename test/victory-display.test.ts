import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDemoRecapRounds,
  buildRecapRounds,
  dualRosterRows,
  formatScoreMargin,
  heroRosterDensity,
  isChampionshipRound,
  realRosterMembers,
  recapStripDensity,
  resolveSceneDisplayCommand,
  winnerHeadlineTier,
  type WinnerSwitchContext,
} from '../ui/victoryDisplay.ts';
import { changeField, parseLocation, serializeState } from '../ui/model.ts';
import type { MapResult } from '../ui/session.ts';

test('only an explicit grand final round crowns a champion', () => {
  for (const round of ['Grand Finals', 'GF', '总决赛']) {
    assert.equal(isChampionshipRound(round), true, round);
  }
  for (const round of [null, undefined, 'Finals', 'BO13', 'Winners Final', 'Losers Final', '胜者组决赛', '半决赛']) {
    assert.equal(isChampionshipRound(round), false, String(round));
  }
});

test('buildRecapRounds builds match-order recap items from v3 mapResults including break, TB, EX and off-pool maps', () => {
  const pool = [
    { id: 'e1', beatmapId: 101, setId: 201, mod: 'NM', label: 'NM1', title: 'Song One', artist: 'A', difficulty: 'Insane' },
    { id: 'e2', beatmapId: 102, mod: 'DT', label: 'DT2', title: 'Song Two', artist: 'B', difficulty: 'Extra' },
    { id: 'e3', beatmapId: 103, mod: 'TB', label: 'TB', title: 'Tiebreaker Song', artist: 'C', difficulty: 'Extreme' },
  ];
  const mapResults: MapResult[] = [
    {
      id: 'r1', entryId: 'e1', beatmapId: 101, mod: 'NM', label: 'NM1', title: 'Song One',
      pickedBy: 'a', winner: 'a', exTeam: null, finalScore: { a: 1250000, b: 1102000 },
      source: 'tosu', counted: true, exDeducted: null, at: '2026-12-09T00:01:00.000Z',
    },
    {
      id: 'r2', entryId: 'e2', beatmapId: 102, mod: 'DT', label: 'DT2', title: 'Song Two',
      pickedBy: 'a', winner: 'b', exTeam: 'b', finalScore: { a: 980000, b: 984200 },
      source: 'tosu', counted: true, exDeducted: 'b', at: '2026-12-09T00:05:00.000Z',
    },
    {
      id: 'r3', entryId: 'e3', beatmapId: 103, mod: 'TB', label: 'TB', title: 'Tiebreaker Song',
      pickedBy: 'b', winner: 'b', exTeam: null, finalScore: { a: 1100000, b: 1100000 },
      source: 'tosu', counted: true, exDeducted: null, at: '2026-12-09T00:10:00.000Z',
    },
    {
      id: 'r4', entryId: null, beatmapId: 555, mod: 'FM', label: 'FMX', title: 'Off-pool Song',
      pickedBy: null, winner: 'a', exTeam: null, finalScore: null,
      source: 'manual', counted: true, exDeducted: null, at: '2026-12-09T00:15:00.000Z',
    },
  ];

  const recap = buildRecapRounds(mapResults, pool);
  assert.equal(recap.length, 4);
  assert.equal(recap[0]!.label, 'NM1');
  assert.equal(recap[0]!.isBreak, false);
  assert.equal(recap[0]!.marginText, '+148k');
  assert.equal(recap[0]!.setId, 201);

  assert.equal(recap[1]!.label, 'DT2');
  assert.equal(recap[1]!.isBreak, true);
  assert.equal(recap[1]!.exTeam, 'b');
  assert.equal(recap[1]!.marginText, "+4'200");

  // TB clears pickedBy and never flags as a break
  assert.equal(recap[2]!.label, 'TB');
  assert.equal(recap[2]!.pickedBy, null);
  assert.equal(recap[2]!.isBreak, false);
  assert.equal(recap[2]!.marginText, '平分');

  // Off-pool map falls back to MapResult fields cleanly
  assert.equal(recap[3]!.label, 'FMX');
  assert.equal(recap[3]!.beatmapId, 555);
  assert.equal(recap[3]!.mod, 'FM');
  assert.equal(recap[3]!.marginText, null);
  assert.equal(formatScoreMargin(null), null);
});

test('realRosterMembers omits placeholder cards when a match has no entered roster', () => {
  const placeholders = [
    { team: 'a' as const, id: 'a-slot-1', slot: 1, role: '', syntheticEx: false, placeholder: true, name: null, osuId: null },
  ];
  const actual = [
    { team: 'a' as const, id: 'a-full-1', slot: 1, role: 'Captain', syntheticEx: false, placeholder: false, name: 'Alice', osuId: 1001 },
    { team: 'a' as const, id: 'a-full-2', slot: 2, role: 'T1', syntheticEx: false, placeholder: false, name: 'Bob', osuId: null },
  ];
  assert.deepEqual(realRosterMembers(placeholders, false), []);
  assert.deepEqual(realRosterMembers(placeholders, true), []);
  assert.equal(realRosterMembers(actual, true).length, 2);
});

test('density helpers, headline tiers and demo winner URL state cover boundary sizes', () => {
  assert.equal(heroRosterDensity(4), 'hero-wide');
  assert.equal(heroRosterDensity(6), 'hero-row');
  assert.equal(heroRosterDensity(8), 'grid-4');
  assert.equal(heroRosterDensity(12), 'grid-6');
  assert.equal(heroRosterDensity(16), 'grid-ultra');

  assert.equal(dualRosterRows(2, 0), 4);
  assert.equal(dualRosterRows(8, 8), 4);
  assert.equal(dualRosterRows(6, 9), 5);
  assert.equal(dualRosterRows(20, 8), 10);

  assert.equal(recapStripDensity(8), 'spacious');
  assert.equal(recapStripDensity(13), 'compact');
  assert.equal(recapStripDensity(14), 'ultra');
  assert.equal(recapStripDensity(20), 'ultra');
  assert.equal(recapStripDensity(21), 'dense');
  assert.equal(recapStripDensity(99), 'dense');

  assert.equal(winnerHeadlineTier('模拟红队'), 'xl');
  assert.equal(winnerHeadlineTier('隔离验证红队 · 中等长度队名'), 'md');
  assert.equal(winnerHeadlineTier('这是一个非常非常非常长用来测试极端防爆版换行的超级无敌队伍名称'), 'sm');

  assert.equal(buildDemoRecapRounds('pending', 'group').length, 0);
  assert.equal(buildDemoRecapRounds('a', 'final').at(-1)?.mod, 'TB');
  assert.equal(buildDemoRecapRounds('draw', 'group').length, 4);

  const initial = parseLocation('', 'scene=victory');
  assert.equal(initial.winnerDemo, 'pending');
  const updated = changeField(initial, 'winnerDemo', 'b');
  assert.equal(updated.winnerDemo, 'b');
  assert.deepEqual(parseLocation('', serializeState(updated)), updated);
});

test('resolveSceneDisplayCommand commits Winner directly on victory switch when final outcome is uniquely ready', () => {
  const base: WinnerSwitchContext = {
    warmup: false,
    paused: false,
    winnerConfirmed: false,
    winner: null,
    winnerForced: false,
    playingNow: false,
    canShowWinnerA: true,
    canShowWinnerB: false,
    canShowDraw: false,
  };

  // Non-victory scenes always remain plain display switches.
  assert.deepEqual(resolveSceneDisplayCommand('mappool', base), { type: 'display', payload: { scene: 'mappool' } });

  // Clean BO11 6-win finish: switching to Winner commits winner directly instead of PENDING.
  assert.deepEqual(resolveSceneDisplayCommand('victory', base), { type: 'winner', payload: { team: 'a' } });
  assert.deepEqual(
    resolveSceneDisplayCommand('victory', { ...base, canShowWinnerA: false, canShowWinnerB: true }),
    { type: 'winner', payload: { team: 'b' } },
  );

  // Clean exhibition draw commits draw directly.
  assert.deepEqual(
    resolveSceneDisplayCommand('victory', { ...base, canShowWinnerA: false, canShowDraw: true }),
    { type: 'winner', payload: { team: null } },
  );

  // Returning to victory when the same Winner is already committed avoids duplicate winner commands.
  assert.deepEqual(
    resolveSceneDisplayCommand('victory', { ...base, winnerConfirmed: true, winner: 'a' }),
    { type: 'display', payload: { scene: 'victory' } },
  );
  assert.deepEqual(
    resolveSceneDisplayCommand('victory', { ...base, winnerConfirmed: true, winner: null, canShowWinnerA: false, canShowDraw: true }),
    { type: 'display', payload: { scene: 'victory' } },
  );
  // Forced winner for the same team is also already committed.
  assert.deepEqual(
    resolveSceneDisplayCommand('victory', { ...base, winnerConfirmed: true, winner: 'a', winnerForced: true }),
    { type: 'display', payload: { scene: 'victory' } },
  );
  // Forced winner for opponent is replaced when the legitimate winner reaches target.
  assert.deepEqual(
    resolveSceneDisplayCommand('victory', { ...base, winnerConfirmed: true, winner: 'b', winnerForced: true }),
    { type: 'winner', payload: { team: 'a' } },
  );

  // Unfinished series, warmup, pause, active playing or ambiguous winners stay on display.
  for (const blocked of [
    { canShowWinnerA: false },
    { warmup: true },
    { paused: true },
    { playingNow: true },
    { canShowWinnerA: true, canShowWinnerB: true },
  ] as const) {
    assert.deepEqual(
      resolveSceneDisplayCommand('victory', { ...base, ...blocked }),
      { type: 'display', payload: { scene: 'victory' } },
    );
  }
});
