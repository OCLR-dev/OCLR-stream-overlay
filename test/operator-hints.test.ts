import test from 'node:test';
import assert from 'node:assert/strict';
import { operatorNextStep } from '../ui/operatorHints.ts';
import { newSession } from '../server/session/model.js';
import type { Session } from '../ui/session.ts';

function fixture() {
  return newSession() as unknown as Session;
}

const hint = (
  s: Session,
  panel: 'mappool' | 'playing' | 'roll' | 'victory' | 'pause' | 'waiting' = 'mappool',
  connection = 'synced',
  ipc: number | null = null,
  roomScores: { left: number | null; right: number | null } | null = null,
) => operatorNextStep(s, panel, connection, !!roomScores, 6, '', ipc, roomScores);

test('reconnect and explicit pause outrank normal BP and TB hints', () => {
  const s = fixture();
  s.series = { a: 5, b: 5 };
  assert.match(hint(s), /决胜比分.*TB/);
  s.paused = true;
  assert.match(hint(s), /返回原画面/);
  assert.match(hint(s, 'mappool', 'disconnected'), /重连/);
});

test('viewing Mappool during active play guides to Playing instead of preparing another Pick', () => {
  const s = fixture();
  s.pool = [{ id: 'nm1', beatmapId: 101, mod: 'NM', label: 'NM1', title: 'Song', artist: '', difficulty: '' }];
  s.bpCursor = { mode: 'roll', banFirst: 'a', pickFirst: 'a', current: { kind: 'pick', team: 'b', slot: null }, queue: [], nextPair: 2 };
  assert.match(hint(s, 'mappool', 'synced', 3), /正在比赛.*Playing/);
  assert.doesNotMatch(hint(s, 'mappool', 'synced', 3), /当前 BP 顺位/);
});

test('skipNextAutoAward surfaces clear guidance during play and Ranking', () => {
  const s = fixture();
  s.skipNextAutoAward = true;
  assert.match(hint(s, 'playing', 'synced', 3), /跳过本局自动计胜/);
  assert.match(hint(s, 'playing', 'synced', 4), /已跳过自动计胜.*手动记录/);
});

test('equal Ranking scores distinguish require_replay from exhibition count_as_draw', () => {
  for (const total of [0, 1000]) {
    const s = fixture();
    assert.match(hint(s, 'playing', 'synced', 4, { left: total, right: total }), /队分相同.*暂不自动计胜.*重新开打/);
    assert.doesNotMatch(hint(s, 'playing', 'synced', 4, { left: total, right: total }), /记录本图平局/);
  }
  const ex = fixture();
  ex.match.stage = 'exhibition';
  ex.match.exhibition = { roundName: '表演赛', series: { type: 'fixed_maps', count: 3, allowDraw: true }, tiedMapPolicy: 'count_as_draw', autoResults: true };
  assert.match(hint(ex, 'playing', 'synced', 4, { left: 1000, right: 1000 }), /允许逐图平局.*记录本图平局/);
});

test('unequal or missing Ranking scores do not claim a tie and reflect auto.results and auto.scenes', () => {
  const s = fixture();
  assert.match(hint(s, 'playing', 'synced', 4, { left: 1000, right: 900 }), /等待自动计胜/);
  s.auto.results = false;
  assert.match(hint(s, 'playing', 'synced', 4, { left: 1000, right: 900 }), /自动计胜已关闭.*手动记胜/);
  s.auto.results = true;
  s.mapResults = [{
    id: 'r1', entryId: 'nm1', beatmapId: 101, mod: 'NM', label: 'NM1', title: 'Song',
    pickedBy: 'a', winner: 'a', exTeam: null, finalScore: { a: 1000, b: 900 },
    source: 'tosu', counted: true, exDeducted: null, at: '2026-12-09T00:00:00.000Z',
  }];
  assert.match(hint(s, 'playing', 'synced', 4, { left: 1000, right: 900 }), /自动回到图池/);
  s.auto.scenes = false;
  assert.doesNotMatch(hint(s, 'playing', 'synced', 4, { left: 1000, right: 900 }), /自动回到图池/);
});

test('series target, TB score, activePick and BP cursor hints guide direct v3 workflow', () => {
  const s = fixture();
  assert.match(hint(s, 'mappool'), /尚无图池/);
  s.pool = [
    { id: 'nm1', beatmapId: 101, mod: 'NM', label: 'NM1', title: 'Song', artist: '', difficulty: '' },
    { id: 'tb', beatmapId: 199, mod: 'TB', label: 'TB', title: 'Tiebreaker', artist: '', difficulty: '' },
  ];
  assert.match(operatorNextStep(s, 'mappool', 'synced', false, 6, 'tb'), /TB 不可 Ban/);

  s.bpCursor = { mode: 'roll', banFirst: 'a', pickFirst: 'b', current: { kind: 'ban', team: 'a', slot: 0 }, queue: [], nextPair: 2 };
  assert.match(hint(s, 'mappool'), /当前 BP 顺位.*Ban 1/);

  s.activePick = { entryId: 'nm1', team: 'b', at: '2026-12-09T00:00:00.000Z', started: false };
  assert.match(hint(s, 'mappool'), /已选 NM1.*等待开打/);

  s.activePick = null;
  s.series = { a: 5, b: 5 };
  assert.match(hint(s, 'mappool'), /决胜比分.*TB/);

  s.series = { a: 6, b: 5 };
  assert.match(hint(s, 'playing'), /展示 Winner/);
});

test('victory panel reflects confirmed, forced and pending states', () => {
  const s = fixture();
  assert.match(hint(s, 'victory'), /强制确认/);
  s.winnerConfirmed = true;
  s.winner = 'a';
  s.winnerForced = true;
  assert.match(hint(s, 'victory'), /已确认.*强制确认/);
  s.winner = null;
  s.winnerForced = false;
  assert.match(hint(s, 'victory'), /表演赛平局/);
});
