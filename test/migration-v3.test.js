import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateToV3, validateSessionV3 } from '../server/session/records.js';
import { SessionStore } from '../server/session/store.js';
import { newSession } from '../server/session/model.js';

function legacyV2Session(schema = 2) {
  return {
    schema,
    id: 'match-legacy-1',
    version: 14,
    match: {
      title: 'OCLR S11 Legacy',
      edition: 's11',
      fixtureId: null,
      poolId: null,
      provenance: 'manual',
      stage: 'group',
      mode: '4v4',
      source: '4x3',
      teams: {
        a: { id: null, name: 'Red', roster: [] },
        b: { id: null, name: 'Blue', roster: [] },
      },
    },
    pool: [
      { id: 'hd1', label: 'HD1', mod: 'HD', beatmapId: 101, title: 'HD Map' },
      { id: 'hr1', label: 'HR1', mod: 'HR', beatmapId: 102, title: 'HR Map' },
      { id: 'nm1', label: 'NM1', mod: 'NM', beatmapId: 103, title: 'NM1 Map' },
      { id: 'nm2', label: 'NM2', mod: 'NM', beatmapId: 104, title: 'NM2 Map' },
      { id: 'dt1', label: 'DT1', mod: 'DT', beatmapId: 105, title: 'DT1 Map' },
    ],
    warmup: false,
    arrived: { a: true, b: true },
    ready: { a: true, b: false },
    roll: { a: 90, b: 40, winner: 'a', banFirst: 'a', pickFirst: 'b' },
    phase: 'bp',
    scene: 'map-result',
    returnScene: null,
    paused: false,
    sceneOverride: null,
    automationVersion: 3,
    auto: { bp: true, scenes: true, results: true, profile: 'stable-tourney', left: 'Red', right: 'Blue', mapDebounceMs: 400, rankingDebounceMs: 250 },
    action: { id: 'act-1', kind: 'pick', team: 'a', slot: null, ordinal: 1 },
    queue: [{ id: 'act-2', kind: 'ban', team: 'a', slot: 1 }],
    bpFlow: { version: 1, mode: 'roll', banFirst: 'a', pickFirst: 'b', nextPair: 2 },
    bans: { a: ['hd1', null], b: ['hr1', null] },
    emptyBans: { a: [false, false], b: [false, true] },
    planVerification: 'referee',
    bpHistory: [{ id: 'h1', kind: 'pick', entryId: 'nm1' }],
    poolChoice: { team: 'a', kind: 'pick' },
    poolMarks: [
      { entryId: 'hr1', status: 'open', team: null }, // clears hr1 ban!
      { entryId: 'dt1', status: 'picked', team: 'a' }, // adds manual pick mark!
    ],
    selections: {},
    results: {},
    pendingResults: [],
    currentSelectionId: 'selection:r2',
    rules: { type: 'oclr', version: 1 },
    rounds: [
      {
        id: 'r1', entryId: 'nm1', pickedBy: 'b', status: 'recorded', winner: 'a',
        resultSource: 'tosu', finalScore: { a: 900000, b: 800000 }, exTeam: 'a',
        scoreCalculation: { rule: 'ex-slots', totalScore: { left: 900000, right: 800000 } },
      },
      {
        id: 'r2', entryId: 'nm2', pickedBy: 'a', status: 'prepared', winner: null,
        source: 'room-map', finalScore: null, exTeam: null,
      },
      {
        id: 'r-void', entryId: 'nm2', pickedBy: 'a', status: 'void', winner: null,
      },
    ],
    currentRoundId: 'r2',
    incident: { kind: 'abort', roundId: 'r2', reason: 'legacy lock' },
    winner: null,
    winnerPending: { team: 'a', endsAt: 999999999999 },
    seriesAdjustment: { a: 2, b: 1 },
    exRevision: { a: 1, b: 0 },
    ex: { team: 'b', remaining: { a: 1, b: 2 } },
    pauseType: 'normal',
    pauseTimer: null,
    resumeAt: null,
    history: [{ id: 'e1', at: '2026-11-01T00:00:00.000Z', version: 1, message: 'old', source: 'manual' }],
    undo: [
      {
        message: 'old undo step',
        state: {
          schema,
          id: 'match-legacy-1',
          match: { title: 'OCLR S11 Legacy', stage: 'group', mode: '4v4', source: '4x3', teams: { a: { id: null, name: 'Red', roster: [] }, b: { id: null, name: 'Blue', roster: [] } } },
          pool: [{ id: 'nm1', label: 'NM1', mod: 'NM', beatmapId: 103, title: 'NM1 Map' }],
          rounds: [],
          currentRoundId: null,
          seriesAdjustment: { a: 1, b: 0 },
          bans: { a: [null, null], b: [null, null] },
          emptyBans: { a: [false, false], b: [false, false] },
          poolMarks: [],
          ex: { team: null, remaining: { a: 2, b: 2 } },
          scene: 'waiting',
          returnScene: null,
          paused: false,
          locked: true,
          automationVersion: 1,
          auto: { bp: false, scenes: false, profile: 'unverified', left: '', right: '' },
          ready: { a: false, b: false },
          roll: { a: null, b: null, winner: null, pickFirst: null, banFirst: null },
          winner: null,
        },
      },
    ],
    commandIds: ['e1'],
  };
}

for (const schema of [1, 2]) {
  test(`migrateToV3 losslessly upgrades schema ${schema} including undo stack and is idempotent`, () => {
    const legacy = legacyV2Session(schema);
    const v3 = migrateToV3(legacy);
    validateSessionV3(v3);

    assert.equal(v3.schema, 3);
    assert.equal(v3.scene, 'playing', 'legacy map-result maps to playing');
    assert.deepEqual(v3.series, { a: 3, b: 1 }, 'recorded win (1:0) + seriesAdjustment (2:1) = 3:1');

    // mapResults extracted from recorded rounds with exDeducted: null
    assert.equal(v3.mapResults.length, 1);
    assert.equal(v3.mapResults[0].id, 'r1');
    assert.equal(v3.mapResults[0].entryId, 'nm1');
    assert.equal(v3.mapResults[0].beatmapId, 103);
    assert.equal(v3.mapResults[0].winner, 'a');
    assert.equal(v3.mapResults[0].pickedBy, 'b');
    assert.equal(v3.mapResults[0].exTeam, 'a');
    assert.equal(v3.mapResults[0].exDeducted, null);
    assert.equal(v3.mapResults[0].counted, true);
    assert.equal(v3.mapResults[0].source, 'tosu');
    assert.deepEqual(v3.mapResults[0].finalScore, { a: 900000, b: 800000 });
    assert.equal(v3.mapResults[0].scoreCalculation.rule, 'ex-slots');

    // bans & picks merged with final visible poolMarks
    assert.deepEqual(v3.bans, { a: ['hd1', null], b: [null, null] }, 'poolMarks open cleared hr1 ban');
    assert.deepEqual(v3.emptyBans, { a: [false, false], b: [false, true] });
    assert.equal(v3.picks.nm1.team, 'b');
    assert.equal(v3.picks.nm2.team, 'a');
    assert.equal(v3.picks.dt1.team, 'a', 'poolMarks picked merged into picks');
    assert.equal(v3.activePick.entryId, 'nm2');
    assert.equal(v3.activePick.started, false);

    // bpCursor preserved
    assert.equal(v3.bpCursor.mode, 'roll');
    assert.deepEqual(v3.bpCursor.current, { kind: 'pick', team: 'a', slot: null, ordinal: 1 });
    assert.deepEqual(v3.bpCursor.queue, [{ kind: 'ban', team: 'a', slot: 1 }]);

    // EX & winner & pauseTeam
    assert.deepEqual(v3.ex, { team: 'b', remaining: { a: 1, b: 2 } });
    assert.equal(v3.winner, null);
    assert.equal(v3.winnerConfirmed, false, 'winnerPending discarded without auto-confirming');
    assert.equal(v3.pauseTeam, null);
    assert.equal(v3.skipNextAutoAward, false);

    // Deprecated fields completely removed
    for (const removed of ['rounds', 'currentRoundId', 'incident', 'seriesAdjustment', 'poolMarks', 'poolChoice',
      'bpHistory', 'planVerification', 'winnerPending', 'exRevision', 'arrived', 'phase', 'selections', 'results', 'pendingResults']) {
      assert.equal(Object.hasOwn(v3, removed), false, `${removed} must be dropped`);
    }

    // Undo stack migrated too, preserving legacy explicit pause (locked: true -> paused: true)
    assert.equal(v3.undo.length, 1);
    assert.equal(v3.undo[0].state.schema, 3);
    assert.deepEqual(v3.undo[0].state.series, { a: 1, b: 0 });
    assert.equal(v3.undo[0].state.paused, true);
    assert.equal(v3.undo[0].state.auto.bp, true);
    assert.equal(Object.hasOwn(v3.undo[0].state, 'rounds'), false);

    // Idempotent
    assert.equal(migrateToV3(v3), v3);
  });
}

test('migrateToV3 preserves confirmed winner and exhibition confirmed draw', () => {
  const won = legacyV2Session(2);
  won.winner = 'a';
  won.winnerPending = null;
  won.phase = 'winner';
  const v3Won = migrateToV3(won);
  assert.equal(v3Won.winner, 'a');
  assert.equal(v3Won.winnerConfirmed, true);

  const draw = legacyV2Session(2);
  draw.winner = null;
  draw.winnerPending = null;
  draw.phase = 'winner';
  const v3Draw = migrateToV3(draw);
  assert.equal(v3Draw.winner, null);
  assert.equal(v3Draw.winnerConfirmed, true);
});

test('validateSessionV3 rejects legacy fields and malformed v3 structures', () => {
  const valid = newSession();
  assert.equal(validateSessionV3(valid), valid);

  const withLegacy = { ...structuredClone(valid), rounds: [] };
  assert.throws(() => validateSessionV3(withLegacy), /INVALID_SESSION_V3.*rounds/);

  const badEx = structuredClone(valid);
  badEx.ex.remaining.a = 3;
  assert.throws(() => validateSessionV3(badEx), /INVALID_SESSION_V3.*ex/);

  const badPauseTeam = structuredClone(valid);
  badPauseTeam.pauseTeam = 'c';
  assert.throws(() => validateSessionV3(badPauseTeam), /INVALID_SESSION_V3.*pauseTeam/);
});

test('SessionStore.open migrates schema 1 and 2 files, creates backup, and rejects corrupt files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'oclr-migrate-v3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const v2File = join(dir, 'v2.json');
  const legacy = legacyV2Session(2);
  await writeFile(v2File, JSON.stringify(legacy));
  const store = await SessionStore.open(v2File);
  t.after(() => store.close());
  assert.equal(store.state.schema, 3);
  assert.deepEqual(store.state.series, { a: 3, b: 1 });
  const files = await readdir(dir);
  const backup = files.find(name => name.startsWith('v2.json.schema-2-') && name.endsWith('.bak'));
  assert.ok(backup, 'must create backup before upgrading v2 file');
  assert.deepEqual(JSON.parse(await readFile(join(dir, backup), 'utf8')), legacy);

  const corruptFile = join(dir, 'corrupt.json');
  await writeFile(corruptFile, JSON.stringify({ schema: 3, version: 0, match: {}, rounds: [] }));
  await assert.rejects(SessionStore.open(corruptFile), /SESSION_RESTORE_FAILED/);
});
