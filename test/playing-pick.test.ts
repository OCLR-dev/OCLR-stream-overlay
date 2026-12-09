import test from 'node:test';
import assert from 'node:assert/strict';
import { newSession } from '../server/session/model.js';
import { playingPickTeam } from '../ui/liveScores.ts';
import type { MapResult, PoolEntry, Session } from '../ui/session.ts';

const map: PoolEntry = { id: 'nm1', beatmapId: 123, mod: 'NM', label: 'NM1', title: '', artist: '', difficulty: '' };

function fixture() {
  const session = newSession() as unknown as Session;
  session.pool = [map];
  session.picks = { [map.id]: { team: 'a', at: '2026-12-09T00:00:00.000Z', source: 'manual' } };
  session.activePick = { entryId: map.id, team: 'a', at: '2026-12-09T00:00:00.000Z', started: false };
  return session;
}

test('Playing Pick follows activePick through preparation, play and recorded Ranking independently of winner', () => {
  const session = fixture();
  assert.equal(playingPickTeam(session, map), 'a');
  session.activePick!.started = true;
  assert.equal(playingPickTeam(session, map), 'a');

  // After confirm-result clears activePick and writes mapResults, pickedBy stays visible in Ranking.
  session.activePick = null;
  const res: MapResult = {
    id: 'res-1', entryId: map.id, beatmapId: map.beatmapId, mod: 'NM', label: 'NM1', title: '',
    pickedBy: 'a', winner: 'b', exTeam: 'b', finalScore: { a: 1000, b: 2000 },
    source: 'tosu', counted: true, exDeducted: 'b', at: '2026-12-09T00:00:00.000Z',
  };
  session.mapResults = [res];
  assert.equal(playingPickTeam(session, map), 'a');

  // Manual pickedBy edit in mapResults is reflected immediately.
  session.mapResults[0]!.pickedBy = 'b';
  assert.equal(playingPickTeam(session, map), 'b');
});

test('room map changes and unpicked slots cannot borrow another map Pick', () => {
  const session = fixture();
  assert.equal(playingPickTeam(session, { ...map, id: 'room-map-456', beatmapId: 456 }), null);
  assert.equal(playingPickTeam(session, { ...map, id: 'nm2' }), null);
});

test('unknown, warmup, cleared and TB maps show no team ownership and rendering does not mutate records', () => {
  const session = fixture();
  const before = JSON.stringify(session);
  assert.equal(playingPickTeam(session, null), null);
  assert.equal(playingPickTeam(null, map), null);
  assert.equal(playingPickTeam(session, { ...map, mod: 'TB' }), null);
  assert.equal(JSON.stringify(session), before);

  session.warmup = true;
  assert.equal(playingPickTeam(session, map), null);
  session.warmup = false;
  session.activePick = null;
  session.picks = {};
  assert.equal(playingPickTeam(session, map), null);
});
