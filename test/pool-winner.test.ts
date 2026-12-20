import test from 'node:test';
import assert from 'node:assert/strict';
import { displaySlotLabel, packPoolColumns, poolDisplay, poolWinner } from '../ui/poolDisplay.ts';
import { newSession } from '../server/session/model.js';
import type { MapResult, Session } from '../ui/session.ts';

function fixture() {
  const s = newSession() as unknown as Session;
  s.pool = [{ id: 'nm1', beatmapId: 101, mod: 'NM', label: 'NM1', title: 'Song', artist: '', difficulty: '' }];
  s.picks = { nm1: { team: 'a', at: '2026-12-09T00:00:00.000Z', source: 'manual' } };
  const result: MapResult = {
    id: 'r1', entryId: 'nm1', beatmapId: 101, mod: 'NM', label: 'NM1', title: 'Song',
    pickedBy: 'a', winner: 'b', exTeam: 'a', finalScore: { a: 900000, b: 1000000 },
    source: 'manual', counted: true, exDeducted: 'a', at: '2026-12-09T00:00:00.000Z',
  };
  s.mapResults = [result];
  return { s, result };
}

test('map winner comes from mapResults independently of Pick and EX, and follows corrections', () => {
  const { s, result } = fixture();
  const before = JSON.stringify(s);
  assert.equal(poolWinner(s, 'nm1'), 'b');
  assert.deepEqual(poolDisplay(s, 'nm1'), { status: 'used', team: 'a' });
  assert.equal(JSON.stringify(s), before);
  result.winner = 'a';
  assert.equal(poolWinner(s, 'nm1'), 'a');
  result.winner = null;
  assert.equal(poolWinner(s, 'nm1'), null);
});

test('series edits without a mapResult cannot invent a map winner', () => {
  const s = newSession() as unknown as Session;
  s.series = { a: 3, b: 1 };
  assert.equal(poolWinner(s, 'nm1'), null);
  assert.equal(poolWinner(s, 'unknown'), null);
});

test('an activePick hides an older result winner until re-recorded', () => {
  const { s } = fixture();
  s.activePick = { entryId: 'nm1', team: 'a', at: '2026-12-09T00:05:00.000Z', started: false };
  assert.deepEqual(poolDisplay(s, 'nm1'), { status: 'picked', team: 'a' });
  assert.equal(poolWinner(s, 'nm1'), null);
  s.activePick = null;
  s.mapResults[0]!.winner = 'a';
  assert.deepEqual(poolDisplay(s, 'nm1'), { status: 'used', team: 'a' });
  assert.equal(poolWinner(s, 'nm1'), 'a');
});

test('TB display has no team Pick attribution; its recorded winner remains visible', () => {
  const { s, result } = fixture();
  s.pool = [{ id: 'tb', beatmapId: 199, mod: 'TB', label: 'TB', title: 'Tiebreaker', artist: '', difficulty: '' }];
  result.entryId = 'tb';
  result.mod = 'TB';
  result.pickedBy = null;
  s.picks = {};
  assert.deepEqual(poolDisplay(s, 'tb'), { status: 'used', team: null });
  assert.equal(poolWinner(s, 'tb'), 'b');
  s.mapResults = [];
  assert.deepEqual(poolDisplay(s, 'tb'), { status: 'open', team: null });
  assert.equal(poolWinner(s, 'tb'), null);
});

test('displaySlotLabel omits trailing 1 for a single TB while preserving multi-TB and standard slot labels', () => {
  const singlePool = [
    { mod: 'NM', label: 'NM1' },
    { mod: 'HD', label: 'HD1' },
    { mod: 'TB', label: 'TB1' },
  ];
  assert.equal(displaySlotLabel({ mod: 'TB', label: 'TB1' }, singlePool), 'TB');
  assert.equal(displaySlotLabel({ mod: 'TB', label: 'TB' }, singlePool), 'TB');
  assert.equal(displaySlotLabel({ mod: 'NM', label: 'NM1' }, singlePool), 'NM1');

  const multiTbPool = [
    { mod: 'NM', label: 'NM1' },
    { mod: 'TB', label: 'TB1' },
    { mod: 'TB', label: 'TB2' },
  ];
  assert.equal(displaySlotLabel({ mod: 'TB', label: 'TB1' }, multiTbPool), 'TB1');
  assert.equal(displaySlotLabel({ mod: 'TB', label: 'TB2' }, multiTbPool), 'TB2');
  assert.equal(displaySlotLabel(null, singlePool), '');
});

test('packPoolColumns packs ordered Mod groups into balanced bento columns', () => {
  const mk = (mod: string, n: number) => ({ mod, entries: Array.from({ length: n }, (_, i) => `${mod}${i + 1}`) });
  const lr = packPoolColumns([mk('NM', 6), mk('HD', 3), mk('HR', 3), mk('DT', 4), mk('FM', 2)]);
  assert.deepEqual(
    lr.map(col => col.groups.map(g => `${g.mod}:${g.entries.length}`)),
    [['NM:6'], ['HD:3', 'HR:3'], ['DT:4', 'FM:2']],
  );
  const mp5 = packPoolColumns([mk('NM', 5), mk('HD', 2), mk('HR', 2), mk('DT', 3), mk('FM', 2), mk('CA', 2)]);
  assert.equal(mp5.length, 4);
  assert.equal(Math.max(...mp5.map(col => col.count)), 5);
});
