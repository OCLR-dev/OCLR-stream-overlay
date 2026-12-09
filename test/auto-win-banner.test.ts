import test from 'node:test';
import assert from 'node:assert/strict';
import { latestAutoWinAward, shortenWinTeamName } from '../ui/autoWinAward.ts';
import type { MapResult, Session } from '../ui/session.ts';

type AwardSession = Pick<Session, 'history' | 'mapResults'>;

const entry = (source: string, message: string, id = 'h1') => ({ id, at: '', version: 1, message, source });
const result = (overrides: Partial<MapResult> = {}): MapResult => ({
  id: 'res-1',
  entryId: 'nm1',
  beatmapId: 101,
  mod: 'NM',
  label: 'NM1',
  title: 'Song',
  pickedBy: 'a',
  winner: 'b',
  exTeam: null,
  finalScore: { a: 3, b: 5 },
  source: 'tosu',
  counted: true,
  exDeducted: null,
  at: '2026-12-09T00:00:00.000Z',
  ...overrides,
});
const session = (history: AwardSession['history'], mapResults: MapResult[] = []): AwardSession =>
  ({ history, mapResults });

test('a live tosu ResultConfirmed event identifies the winning side from mapResults', () => {
  const res = result({ id: 'res-1', source: 'tosu', winner: 'b' });
  const event: AwardSession['history'][number] = {
    ...entry('tosu', 'tosu 最终队分 3:5 · 自动计胜'),
    changes: [{ type: 'ResultConfirmed', resultId: 'res-1', winner: 'b', scores: { left: 3, right: 5 } }],
  };
  const award = latestAutoWinAward(session([event], [res]));
  assert.equal(award?.team, 'b');
  assert.equal(award?.id, 'h1');
  assert.equal(award?.left, 3);
  assert.equal(award?.right, 5);
});

test('manual edits, deletions, retractions and manual recordings never start the celebration', () => {
  const event: AwardSession['history'][number] = {
    ...entry('tosu', 'tosu 最终队分 3:5 · 自动计胜'),
    changes: [{ type: 'ResultConfirmed', resultId: 'res-1', winner: 'b', scores: { left: 3, right: 5 } }],
  };
  // Retracted or deleted from mapResults -> null
  assert.equal(latestAutoWinAward(session([event], [])), null);
  // Manually overridden winner -> source becomes 'manual' -> null
  assert.equal(latestAutoWinAward(session([event], [result({ id: 'res-1', source: 'manual', winner: 'b' })])), null);
  // Winner changed -> mismatch -> null
  assert.equal(latestAutoWinAward(session([event], [result({ id: 'res-1', source: 'tosu', winner: 'a' })])), null);
  // Manual history entry without ResultConfirmed -> null
  assert.equal(latestAutoWinAward(session([entry('manual', '已记录 NM1：左队 胜')], [result({ source: 'manual', winner: 'a' })])), null);
});

test('the newest valid ResultConfirmed event wins when history holds several awards', () => {
  const res1 = result({ id: 'res-1', winner: 'a', finalScore: { a: 7, b: 6 } });
  const res2 = result({ id: 'res-2', winner: 'b', finalScore: { a: 6, b: 8 } });
  const h1: AwardSession['history'][number] = {
    ...entry('tosu', 'award 1', 'h1'),
    changes: [{ type: 'ResultConfirmed', resultId: 'res-1', winner: 'a', scores: { left: 7, right: 6 } }],
  };
  const h2: AwardSession['history'][number] = {
    ...entry('tosu', 'award 2', 'h2'),
    changes: [{ type: 'ResultConfirmed', resultId: 'res-2', winner: 'b', scores: { left: 6, right: 8 } }],
  };
  const award = latestAutoWinAward(session([h1, h2], [res1, res2]));
  assert.equal(award?.id, 'h2');
  assert.equal(award?.team, 'b');
  assert.equal(award?.left, 6);
  assert.equal(award?.right, 8);
});

test('long team names shorten without splitting wide characters', () => {
  assert.equal(shortenWinTeamName('Team Liquid'), 'Team Liquid');
  assert.equal(shortenWinTeamName('一二三四五六七八九十一二三四五六七'), '一二三四五六七八九十一二三四五六…');
  assert.equal(shortenWinTeamName('😀😀😀', 2), '😀😀…');
  assert.equal(shortenWinTeamName('  OCLR  '), 'OCLR');
});
