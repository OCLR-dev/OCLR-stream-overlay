import test from 'node:test';
import assert from 'node:assert/strict';
import { newSession, transition, SCENES } from '../server/session/model.js';
import { migrateToV3 } from '../server/session/records.js';
import { scenes, parseLocation, normalizeScene } from '../ui/model.ts';

test('Ranking has no separate public scene and old result links resolve to Playing', () => {
  assert.equal(SCENES.includes('map-result'), false);
  assert.equal((scenes as readonly string[]).includes('map-result'), false);
  for (const hash of ['#map-result', '#scene=map-result']) assert.equal(parseLocation('', hash).scene, 'playing');
  assert.equal(parseLocation('?scene=map-result').scene, 'playing');
  assert.equal(normalizeScene('map-result'), 'playing');
});

test('legacy v2 saved map-result scenes, pause return targets and undo snapshots migrate to v3 playing', () => {
  const v2 = {
    schema: 2,
    id: 'legacy-1',
    version: 3,
    match: newSession().match,
    pool: [],
    rounds: [],
    currentRoundId: null,
    bans: { a: [null, null], b: [null, null] },
    emptyBans: { a: [false, false], b: [false, false] },
    seriesAdjustment: { a: 0, b: 0 },
    ex: { team: null, remaining: { a: 2, b: 2 } },
    ready: { a: false, b: false },
    roll: { a: null, b: null, winner: null, pickFirst: null, banFirst: null },
    warmup: false,
    scene: 'map-result',
    returnScene: 'map-result',
    paused: false,
    pauseType: 'normal',
    sceneOverride: { scene: 'map-result', until: 'next-match-event' },
    winner: null,
    auto: newSession().auto,
    history: [],
    undo: [{ message: '旧场景', state: { id: 'legacy-1', match: newSession().match, pool: [], rounds: [], scene: 'map-result', returnScene: 'map-result' } }],
    commandIds: [],
  };
  const original = structuredClone(v2);
  const next = migrateToV3(v2);
  assert.equal(next.schema, 3);
  assert.equal(next.scene, 'playing');
  assert.equal(next.returnScene, 'playing');
  assert.equal(next.sceneOverride.scene, 'playing');
  assert.equal(next.undo[0].state.scene, 'playing');
  assert.deepEqual(v2, original);
});

test('old display commands still work through the Playing alias without recording a mapResult', () => {
  const state = newSession();
  const next = transition(state, { id: crypto.randomUUID(), version: state.version, type: 'display', payload: { scene: 'map-result' } });
  assert.equal(next.scene, 'playing');
  assert.equal(next.sceneOverride.scene, 'playing');
  assert.deepEqual(next.mapResults, []);
});
