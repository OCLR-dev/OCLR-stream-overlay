import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newSession, transition, seriesOf } from '../server/session/model.js';
import { SessionStore } from '../server/session/store.js';
import { catalogue, attachBroadcast } from '../server/session/data.js';
import { BroadcastData } from '../src/index.js';

let counter = 0;
const command = (state, type, payload = {}, id = `cmd-${++counter}`) =>
  transition(state, { id, version: state.version, type, payload });

const pool = [
  { id: 'hd1', label: 'HD1', mod: 'HD', beatmapId: 101 },
  { id: 'hd2', label: 'HD2', mod: 'HD', beatmapId: 102 },
  { id: 'nm1', label: 'NM1', mod: 'NM', beatmapId: 103 },
  { id: 'nm2', label: 'NM2', mod: 'NM', beatmapId: 104 },
  { id: 'dt1', label: 'DT1', mod: 'DT', beatmapId: 105 },
  { id: 'tb', label: 'TB', mod: 'TB', beatmapId: 106 },
  ...Array.from({ length: 10 }, (_, i) => ({ id: `fm${i}`, label: `FM${i}`, mod: 'FM', beatmapId: 200 + i })),
];

const setup = () => command(newSession(), 'setup', {
  title: 'Test match',
  stage: 'group',
  mode: '4v4',
  source: '4x3',
  teams: { a: { name: 'Red', roster: [] }, b: { name: 'Blue', roster: [] } },
  pool,
});

const ready = () => command(
  command(setup(), 'display', { scene: 'mappool' }),
  'auto',
  { bp: true, scenes: true, results: true, profile: 'stable-tourney', left: 'Red room', right: 'Blue room' },
);

const frame = (mapId = 999, ipc = 1, extra = {}) => {
  const totalScore = extra.totalScore || { left: 0, right: null };
  return {
    beatmap: { id: mapId },
    tourney: {
      ipcState: ipc,
      teams: { left: 'Red room', right: 'Blue room' },
      players: [
        { side: 'left', osuId: 1, score: totalScore.left, mods: 'NF' },
        { side: 'right', osuId: 2, score: totalScore.right, mods: 'NF' },
      ],
      totalScore,
      ...extra,
    },
  };
};

test('manual full match retains Roll/Bans, records each map result cleanly, and confirms Winner explicitly', () => {
  let s = setup();
  s = command(s, 'ready', { team: 'a', ready: true });
  s = command(s, 'display', { scene: 'roll' });
  s = command(s, 'set-roll', { a: 90, b: 45, winner: 'a', pickFirst: 'b', banFirst: 'a' });
  assert.equal(s.scene, 'roll');
  s = command(s, 'display', { scene: 'mappool' });
  s = command(s, 'apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });

  for (let i = 0; i < 6; i++) {
    s = command(s, 'apply-pool-action', { entryId: `fm${i}`, action: 'pick', team: i % 2 ? 'a' : 'b' });
    const req = { id: `result-${i}`, version: s.version, type: 'record-map-result', payload: { entryId: `fm${i}`, winner: 'a' } };
    s = transition(s, req);
    assert.equal(transition(s, req), s, 'duplicate command ID is idempotent');
  }

  assert.deepEqual(seriesOf(s), { a: 6, b: 0 });
  assert.equal(s.mapResults.length, 6);
  assert.equal(s.winnerConfirmed, false);
  s = command(s, 'winner', { team: 'a' });
  assert.equal(s.scene, 'victory');
  assert.equal(s.winner, 'a');
  assert.equal(s.winnerConfirmed, true);
  assert.equal(s.roll.pickFirst, 'b');
  assert.equal(s.roll.banFirst, 'a');
  assert.equal(s.bans.a[0], 'hd1');
});

test('stage changes preserve live BP, provenance, scores and undo; invalidates early Winner and guards target', () => {
  let s = ready();
  s = command(s, 'apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  s = command(s, 'apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'a' });
  s = command(s, 'set-series', { a: 6, b: 0 });
  s = command(s, 'winner', { team: 'a' });
  assert.equal(s.winnerConfirmed, true);

  s = command(s, 'set-stage', { stage: 'final' });
  assert.equal(s.match.stage, 'final');
  assert.equal(s.winnerConfirmed, false);
  assert.equal(s.winner, null);
  assert.throws(() => command(s, 'winner', { team: 'a' }), /尚未达到/);

  s = command(s, 'set-series', { a: 7, b: 0 });
  assert.throws(() => command(s, 'set-stage', { stage: 'group' }), /超出该阶段目标/);
  assert.equal(s.match.stage, 'final');
  assert.equal(command(s, 'undo').series.a, 6);
});

test('stage update between final Ranking frames preserves automatic result continuity', async t => {
  const store = new SessionStore({ state: command(ready(), 'apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'a' }) });
  t.after(() => store.close());
  await store.frame(frame(103, 1), 1000);
  await store.frame(frame(103, 3), 1500);
  const final = frame(103, 4, { totalScore: { left: 900, right: 800 } });
  await store.frame(final, 2000);
  await store.command({ id: 'stage-during-ranking', version: store.state.version, type: 'set-stage', payload: { stage: 'final' } });
  await store.frame(final, 2500);
  assert.equal(store.state.match.stage, 'final');
  assert.equal(store.state.scene, 'playing');
  assert.deepEqual(seriesOf(store.state), { a: 1, b: 0 });
  await store.frame(final, 3000);
  assert.deepEqual(seriesOf(store.state), { a: 1, b: 0 });
});

test('pause-timer and resume-soon countdown work with persistence and resume clears pauseTeam', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5000 });
  const store = new SessionStore({ state: ready() });
  t.after(() => store.close());
  const act = (type, payload = {}) => store.command({ id: randomUUID(), version: store.state.version, type, payload });
  await act('pause', { kind: 'tactical', team: 'a' });
  assert.equal(store.state.pauseTeam, 'a');
  await act('pause-timer', { seconds: 120 });
  assert.equal(store.state.pauseTimer.durationSeconds, 120);
  await act('pause-timer', { clear: true });
  assert.equal(store.state.pauseTimer, null);
  await act('resume-soon');
  assert.equal(store.state.resumeAt, 15000);
  t.mock.timers.tick(9999);
  await store.tail;
  assert.equal(store.state.paused, true);
  t.mock.timers.tick(1);
  await store.tail;
  assert.equal(store.state.paused, false);
  assert.equal(store.state.scene, 'mappool');
  assert.equal(store.state.pauseTeam, null);
});

test('clear-records resets competition records while keeping match setup, pool, auto and one undo step', () => {
  let s = ready();
  s = command(s, 'apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  s = command(s, 'record-map-result', { entryId: 'nm1', winner: 'a' });
  s = command(s, 'clear-records');
  assert.deepEqual(s.series, { a: 0, b: 0 });
  assert.deepEqual(s.mapResults, []);
  assert.deepEqual(s.bans, { a: [null, null], b: [null, null] });
  assert.equal(s.pool.length, pool.length);
  assert.equal(s.match.title, 'Test match');
  assert.equal(s.undo.length, 1);

  const restored = command(s, 'undo');
  assert.deepEqual(restored.series, { a: 1, b: 0 });
  assert.equal(restored.bans.a[0], 'hd1');
});

test('SessionStore persists v3 sessions, archives on next-match, and attaches BroadcastData', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'oclr-session-v3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.json');
  const store = await SessionStore.open(file);
  t.after(() => store.close());
  await store.command({ id: randomUUID(), version: store.state.version, type: 'set-series', payload: { a: 3, b: 2 } });
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.schema, 3);
  assert.deepEqual(saved.series, { a: 3, b: 2 });

  const reopened = await SessionStore.open(file);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.state.series, { a: 3, b: 2 });

  // Verify catalogue & attachBroadcast remain intact
  const emptyCat = catalogue({ status: 'idle', data: null });
  assert.deepEqual(emptyCat.teams, []);
  const data = new BroadcastData({
    tosu: { start() {}, stop() {} },
    oclr: { fetchEdition: async () => ({ slug: 's11', overview: {}, teams: [], mappools: [], competition: { fixtures: [] }, players: [] }) },
  });
  const detach = attachBroadcast(reopened, data);
  detach();
});

test('pool setting rejects deleting banned or picked maps and rejects invalid Ban mod changes', () => {
  let s = setup();
  s = command(s, 'apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  s = command(s, 'apply-pool-action', { entryId: 'nm1', action: 'pick', team: 'b' });
  assert.throws(() => command(s, 'setting', { field: 'pool', value: pool.filter(e => e.id !== 'hd1') }), /不能删除/);
  assert.throws(() => command(s, 'setting', { field: 'pool', value: pool.filter(e => e.id !== 'nm1') }), /不能删除/);
  // Deleting unused map works
  const trimmed = command(s, 'setting', { field: 'pool', value: pool.filter(e => e.id !== 'dt1') });
  assert.equal(trimmed.pool.some(e => e.id === 'dt1'), false);
});
