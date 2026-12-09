import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { migrateToV3, validateSessionV3 } from '../server/session/records.js';
import { SessionStore } from '../server/session/store.js';
import { newSession, transition } from '../server/session/model.js';

const cmd = (s, type, payload = {}) => transition(s, { id: randomUUID(), version: s.version, type, payload });

const samplePool = [
  { id: 'hd1', label: 'HD1', mod: 'HD', beatmapId: 101, title: 'HD Map' },
  { id: 'hr1', label: 'HR1', mod: 'HR', beatmapId: 102, title: 'HR Map' },
  { id: 'nm1', label: 'NM1', mod: 'NM', beatmapId: 103, title: 'NM1 Map' },
  { id: 'nm2', label: 'NM2', mod: 'NM', beatmapId: 104, title: 'NM2 Map' },
  { id: 'dt1', label: 'DT1', mod: 'DT', beatmapId: 105, title: 'DT1 Map' },
  { id: 'fm1', label: 'FM1', mod: 'FM', beatmapId: 106, title: 'FM1 Map' },
];

// Authentic schema 1 snapshot (no v2 selections/results/pendingResults/exRevision graph fields).
function legacyV1Session() {
  return {
    schema: 1,
    id: 'match-legacy-v1',
    version: 8,
    match: {
      title: 'OCLR S11 Legacy v1',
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
    pool: samplePool,
    warmup: false,
    arrived: { a: true, b: true },
    ready: { a: true, b: false },
    roll: { a: 90, b: 40, winner: 'a', banFirst: 'a', pickFirst: 'b' },
    phase: 'bp',
    scene: 'map-result',
    returnScene: null,
    paused: false,
    locked: true,
    sceneOverride: null,
    automationVersion: 1,
    auto: { bp: false, scenes: false, profile: 'unverified', left: '', right: '', mapDebounceMs: 400, rankingDebounceMs: 250 },
    action: { id: 'act-1', kind: 'pick', team: 'a', slot: null, ordinal: 1 },
    queue: [{ id: 'act-2', kind: 'ban', team: 'a', slot: 1 }],
    bpFlow: { version: 1, mode: 'roll', banFirst: 'a', pickFirst: 'b', nextPair: 2 },
    bans: { a: ['hd1', 'hr1'], b: ['dt1', null] },
    emptyBans: { a: [false, false], b: [false, true] },
    poolMarks: [
      { entryId: 'fm1', status: 'banned', team: 'a' }, // placed before open -> must still land once hd1 opens!
      { entryId: 'hd1', status: 'open', team: null },
    ],
    rounds: [
      {
        id: 'r1', entryId: 'nm1', pickedBy: 'b', status: 'recorded', winner: 'a',
        resultSource: 'tosu', finalScore: { a: 900000, b: 800000 }, exTeam: 'a',
        at: '2026-11-01T00:01:00.000Z',
      },
    ],
    currentRoundId: 'r1',
    winner: null,
    seriesAdjustment: { a: 2, b: 0 },
    ex: { team: null, remaining: { a: 1, b: 2 } },
    pauseType: 'normal',
    pauseTimer: null,
    resumeAt: null,
    history: [{ id: 'e1', at: '2026-11-01T00:00:00.000Z', version: 1, message: 'old', source: 'manual' }],
    undo: [
      {
        message: 'old undo step',
        state: {
          schema: 1,
          id: 'match-legacy-v1',
          match: {
            title: 'OCLR S11 Legacy v1', stage: 'group', mode: '4v4', source: '4x3',
            teams: { a: { id: null, name: 'Red', roster: [] }, b: { id: null, name: 'Blue', roster: [] } },
          },
          pool: samplePool,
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

// Authentic schema 2 snapshot passing v2 graph relations: selections, results, pendingResults, exRevision, negative adjustment.
function legacyV2Session() {
  return {
    schema: 2,
    id: 'match-legacy-v2',
    version: 14,
    match: {
      title: 'OCLR S11 Legacy v2',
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
    pool: samplePool,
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
    bans: { a: ['hd1', 'hr1'], b: ['dt1', null] },
    emptyBans: { a: [false, false], b: [false, true] },
    planVerification: 'referee',
    bpHistory: [{ id: 'h1', kind: 'pick', entryId: 'nm1' }],
    poolChoice: { team: 'a', kind: 'pick' },
    poolMarks: [
      { entryId: 'fm1', status: 'banned', team: 'a' }, // P1.8: banned C before freeing hd1
      { entryId: 'hd1', status: 'open', team: null },
      { entryId: 'nm2', status: 'open', team: null },  // P1.9: clears display mark on active prepared round
    ],
    rules: { type: 'oclr', version: 1 },
    rounds: [
      {
        id: 'r1', attemptId: 'r1', selectionId: 'selection:r1', resultId: 'result:r1',
        entryId: 'nm1', pickedBy: 'b', status: 'recorded', winner: 'a',
        resultSource: 'tosu', finalScore: { a: 900000, b: 800000 }, exTeam: 'a',
        scoreCalculation: { rule: 'ex-slots', totalScore: { left: 900000, right: 800000 } },
        at: '2026-11-01T00:01:00.000Z',
      },
      {
        id: 'r-stale-ex', attemptId: 'r-stale-ex', selectionId: 'selection:r-stale-ex', resultId: 'result:r-stale-ex',
        entryId: 'dt1', pickedBy: 'a', status: 'recorded', winner: 'a',
        resultSource: 'manual', finalScore: { a: 850000, b: 750000 }, exTeam: 'b',
        at: '2026-11-01T00:02:00.000Z',
      },
      {
        id: 'r-void', attemptId: 'r-void', selectionId: 'selection:r2', resultId: 'result:r-void',
        entryId: 'nm2', pickedBy: 'a', status: 'void', winner: null,
        at: '2026-11-01T00:03:00.000Z',
      },
      {
        id: 'r2', attemptId: 'r2', selectionId: 'selection:r2', resultId: 'result:r2',
        replayOf: 'r-void', entryId: 'nm2', pickedBy: 'a', status: 'prepared', winner: null,
        source: 'room-map', finalScore: null, exTeam: null,
        at: '2026-11-01T00:04:00.000Z',
      },
    ],
    selections: {
      'selection:r1': {
        id: 'selection:r1', actionId: null, entryId: 'nm1', pickedBy: 'b', exTeam: 'a',
        consumption: { team: 'a', revision: 1 }, // matches exRevision.a === 1 -> exDeducted: 'a'
      },
      'selection:r-stale-ex': {
        id: 'selection:r-stale-ex', actionId: null, entryId: 'dt1', pickedBy: 'a', exTeam: 'b',
        consumption: { team: 'b', revision: 0 }, // stale vs exRevision.b === 2 -> exDeducted: null
      },
      'selection:r2': {
        id: 'selection:r2', actionId: null, entryId: 'nm2', pickedBy: 'a', exTeam: null,
        consumption: null,
      },
    },
    results: {
      'result:r1': {
        id: 'result:r1', attemptId: 'r1', selectionId: 'selection:r1', status: 'confirmed',
        winner: 'a', source: 'tosu', scores: { a: 900000, b: 800000 }, protected: false, revision: 1,
      },
      'result:r-stale-ex': {
        id: 'result:r-stale-ex', attemptId: 'r-stale-ex', selectionId: 'selection:r-stale-ex', status: 'confirmed',
        winner: 'a', source: 'manual', scores: { a: 850000, b: 750000 }, protected: true, revision: 1,
      },
      'result:r-void': {
        id: 'result:r-void', attemptId: 'r-void', selectionId: 'selection:r2', status: 'withdrawn',
        winner: null, source: null, scores: null, protected: false, revision: 1,
      },
      'result:r2': {
        id: 'result:r2', attemptId: 'r2', selectionId: 'selection:r2', status: 'unconfirmed',
        winner: null, source: null, scores: null, protected: false, revision: 1,
      },
    },
    pendingResults: [],
    currentRoundId: 'r2',
    currentSelectionId: 'selection:r2',
    incident: { kind: 'abort', roundId: 'r2', reason: 'legacy lock' },
    winner: null,
    winnerPending: { team: 'a', endsAt: 999999999999 },
    seriesAdjustment: { a: -1, b: 1 }, // negative adjustment: 2 recorded A wins - 1 = 1, 0 B + 1 = 1
    exRevision: { a: 1, b: 2 },
    ex: { team: 'b', remaining: { a: 1, b: 2 } },
    pauseType: 'normal',
    pauseTimer: null,
    resumeAt: null,
    history: [{ id: 'e1', at: '2026-11-01T00:00:00.000Z', version: 1, message: 'old', source: 'manual' }],
    undo: [
      {
        message: 'old undo step',
        state: {
          schema: 2,
          id: 'match-legacy-v2',
          match: {
            title: 'OCLR S11 Legacy v2', stage: 'group', mode: '4v4', source: '4x3',
            teams: { a: { id: null, name: 'Red', roster: [] }, b: { id: null, name: 'Blue', roster: [] } },
          },
          pool: samplePool,
          rounds: [],
          selections: {},
          results: {},
          pendingResults: [],
          currentRoundId: null,
          currentSelectionId: null,
          seriesAdjustment: { a: 1, b: 0 },
          bans: { a: [null, null], b: [null, null] },
          emptyBans: { a: [false, false], b: [false, false] },
          poolMarks: [],
          exRevision: { a: 0, b: 0 },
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

test('migrateToV3 losslessly upgrades authentic schema 1 snapshot including undo stack and two-pass poolMarks', () => {
  const legacy = legacyV1Session();
  const v3 = migrateToV3(legacy);
  validateSessionV3(v3);

  assert.equal(v3.schema, 3);
  assert.equal(v3.scene, 'playing');
  assert.equal(v3.paused, true, 'v1 locked upgrades to explicit paused');
  assert.deepEqual(v3.series, { a: 3, b: 0 });
  assert.equal(v3.mapResults[0].exDeducted, null, 'v1 has no selection consumption record');
  assert.deepEqual(v3.bans.a, ['fm1', 'hr1'], 'P1.8: freed hd1 slot accepts fm1 ban regardless of poolMarks order');
  assert.equal(v3.undo[0].state.paused, true);
  assert.equal(v3.undo[0].state.auto.bp, true);
  assert.equal(migrateToV3(v3), v3);
});

test('migrateToV3 upgrades authentic schema 2 snapshot with negative adjustment, matching EX consumption, poolMarks order, and open-marked activePick', () => {
  const legacy = legacyV2Session();
  const v3 = migrateToV3(legacy);
  validateSessionV3(v3);

  assert.equal(v3.schema, 3);
  assert.equal(v3.scene, 'playing');
  assert.deepEqual(v3.series, { a: 1, b: 1 }, '2 recorded A wins + (-1) adjustment = 1, 0 + 1 = 1');

  // P0.8: matching revision migrates exDeducted; mismatched revision falls back to null
  assert.equal(v3.mapResults.length, 2);
  assert.equal(v3.mapResults[0].id, 'r1');
  assert.equal(v3.mapResults[0].exDeducted, 'a', 'matching exRevision preserves known EX debit');
  assert.equal(v3.mapResults[0].scoreCalculation.rule, 'ex-slots');
  assert.equal(v3.mapResults[1].id, 'r-stale-ex');
  assert.equal(v3.mapResults[1].exDeducted, null, 'mismatched exRevision treats historical EX debit as unknown');

  // P0.8 end-to-end: replaying r1 refunds EX without double-deducting when re-recorded
  const onlyR1 = structuredClone(v3);
  onlyR1.mapResults = [onlyR1.mapResults[0]];
  let replayed = cmd(onlyR1, 'replay-last-map');
  assert.equal(replayed.ex.remaining.a, 2, 'refunded known migrated EX deduction');
  assert.equal(replayed.ex.team, 'a');
  replayed = cmd(replayed, 'record-map-result', { entryId: 'nm1', winner: 'a' });
  assert.equal(replayed.ex.remaining.a, 1, 're-recording deducts once back to 1, never double-deducting to 0');

  // P1.8: fm1 banned before hd1 opened still lands in freed slot
  assert.deepEqual(v3.bans.a, ['fm1', 'hr1']);
  assert.deepEqual(v3.emptyBans.b, [false, true]);

  // P1.9: activePick recovered from prepared currentRound even when poolMarks cleared nm2 to open
  assert.equal(v3.picks.nm2, undefined);
  assert.deepEqual(v3.activePick, {
    entryId: 'nm2',
    team: 'a',
    at: '2026-11-01T00:04:00.000Z',
    started: false,
  });

  // bpCursor & EX & winner
  assert.equal(v3.bpCursor.mode, 'roll');
  assert.deepEqual(v3.bpCursor.current, { kind: 'pick', team: 'a', slot: null, ordinal: 1 });
  assert.deepEqual(v3.bpCursor.queue, [{ kind: 'ban', team: 'a', slot: 1 }]);
  assert.deepEqual(v3.ex, { team: 'b', remaining: { a: 1, b: 2 } });
  assert.equal(v3.winnerConfirmed, false);

  // Deprecated fields removed from top-level and undo
  for (const removed of [
    'rounds', 'currentRoundId', 'currentSelectionId', 'selections', 'results', 'pendingResults',
    'seriesAdjustment', 'incident', 'poolMarks', 'poolChoice', 'bpHistory', 'planVerification',
    'winnerPending', 'exRevision', 'arrived', 'phase', 'action', 'queue', 'bpFlow', 'rules',
    'automationVersion', 'locked',
  ]) {
    assert.equal(Object.hasOwn(v3, removed), false, `${removed} must be dropped`);
    assert.equal(Object.hasOwn(v3.undo[0].state, removed), false, `undo ${removed} must be dropped`);
  }

  assert.equal(migrateToV3(v3), v3);
});

test('migrateToV3 preserves confirmed winner and exhibition confirmed draw', () => {
  const won = legacyV2Session();
  won.winner = 'a';
  won.winnerPending = null;
  won.phase = 'winner';
  const v3Won = migrateToV3(won);
  assert.equal(v3Won.winner, 'a');
  assert.equal(v3Won.winnerConfirmed, true);

  const draw = legacyV2Session();
  draw.winner = null;
  draw.winnerPending = null;
  draw.phase = 'winner';
  const v3Draw = migrateToV3(draw);
  assert.equal(v3Draw.winner, null);
  assert.equal(v3Draw.winnerConfirmed, true);
});

test('P1.12: validateSessionV3 rejects all removed legacy fields and unrunnable match/auto shapes in top-level and undo', () => {
  const valid = newSession();
  assert.equal(validateSessionV3(valid), valid);

  // Reject unrunnable teams and auto
  const badTeam = structuredClone(valid);
  badTeam.match.teams.a = null;
  assert.throws(() => validateSessionV3(badTeam), /INVALID_SESSION_V3.*match\.teams\.a/);

  const badAuto = structuredClone(valid);
  badAuto.auto = {};
  assert.throws(() => validateSessionV3(badAuto), /INVALID_SESSION_V3.*auto/);

  // Reject all removed legacy keys on top-level and inside undo
  const legacyKeys = ['rounds', 'action', 'queue', 'bpFlow', 'rules', 'automationVersion', 'locked'];
  for (const key of legacyKeys) {
    const top = { ...structuredClone(valid), [key]: null };
    assert.throws(() => validateSessionV3(top), new RegExp(`INVALID_SESSION_V3.*${key}`));

    const inUndo = structuredClone(valid);
    inUndo.undo = [{ message: 'old', state: { ...structuredClone(valid), [key]: null } }];
    delete inUndo.undo[0].state.version;
    delete inUndo.undo[0].state.history;
    delete inUndo.undo[0].state.undo;
    delete inUndo.undo[0].state.commandIds;
    assert.throws(() => validateSessionV3(inUndo), new RegExp(`INVALID_SESSION_V3.*${key}`));
  }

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
  const legacy = legacyV2Session();
  await writeFile(v2File, JSON.stringify(legacy));
  const store = await SessionStore.open(v2File);
  t.after(() => store.close());
  assert.equal(store.state.schema, 3);
  assert.deepEqual(store.state.series, { a: 1, b: 1 });
  const files = await readdir(dir);
  const backup = files.find(name => name.startsWith('v2.json.schema-2-') && name.endsWith('.bak'));
  assert.ok(backup, 'must create backup before upgrading v2 file');
  assert.deepEqual(JSON.parse(await readFile(join(dir, backup), 'utf8')), legacy);

  const corruptFile = join(dir, 'corrupt.json');
  await writeFile(corruptFile, JSON.stringify({ schema: 3, version: 0, match: {}, rounds: [] }));
  await assert.rejects(SessionStore.open(corruptFile), /SESSION_RESTORE_FAILED/);
});
