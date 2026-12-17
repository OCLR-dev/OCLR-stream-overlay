import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { newCustomSession, transition, seriesOf } from '../server/session/model.js';
import { SessionStore } from '../server/session/store.js';
import { startCustomMatch } from '../server/custom-match.js';

const send = (s, type, payload = {}) => transition(s, { id: crypto.randomUUID(), version: s.version, type, payload });
function setup() {
  let s = send(newCustomSession(), 'setting', { field: 'bestOf', value: 9 });
  s = send(s, 'setting', { field: 'stageName', value: '独立阶段' });
  s = send(s, 'setting', { field: 'pool', value: [1, 2, 3].map(id => ({ id: `m${id}`, beatmapId: id, mod: id === 3 ? 'CA' : 'NM', label: id === 3 ? 'CA1' : `NM${id}` })) });
  s = send(s, 'auto', { ...s.auto, wsUrl: 'ws://127.0.0.1:24054/websocket/v2' });
  return s;
}
const prepared = () => send(setup(), 'apply-pool-action', { entryId: 'm1', action: 'pick', team: 'a' });
const frame = (id, ipc, cleared = false) => ({
  beatmap: { id },
  tourney: {
    ipcState: ipc,
    scoreVisible: !cleared,
    teams: { left: 'L', right: 'R' },
    totalScore: { left: cleared ? 0 : 900, right: cleared ? 0 : 800 },
    players: [
      { side: 'left', osuId: cleared ? 0 : 1, score: cleared ? 0 : 900, mods: 'NF' },
      { side: 'right', osuId: cleared ? 0 : 2, score: cleared ? 0 : 800, mods: 'NF' },
    ],
  },
});

test('v1/v2 custom migration upgrades to schema v3 preserving BO, text rule, CA, source URL and undo; original bytes are backed up', async t => {
  const s0 = setup();
  const legacyV1 = {
    schema: 1,
    id: s0.id,
    version: 3,
    match: s0.match,
    pool: s0.pool,
    bans: { a: [null, null], b: [null, null] },
    emptyBans: { a: [false, false], b: [false, false] },
    rounds: [{ id: 'r1', entryId: 'm1', pickedBy: 'a', status: 'prepared', at: '2026-11-01T00:00:00Z' }],
    currentRoundId: 'r1',
    bpFlow: { mode: 'rule', banFirst: null, pickFirst: null, repeatTeam: 'b' },
    action: null,
    queue: [],
    ex: { team: null, remaining: { a: 2, b: 2 } },
    ready: { a: false, b: false },
    roll: { a: null, b: null, winner: null, pickFirst: null, banFirst: null },
    warmup: false,
    scene: 'mappool',
    returnScene: null,
    paused: false,
    pauseType: 'normal',
    pauseTimer: null,
    resumeAt: null,
    sceneOverride: null,
    winner: null,
    auto: s0.auto,
    history: [],
    undo: [{ message: 'old step', state: { ...structuredClone(s0), schema: 1, rounds: [], currentRoundId: null } }],
    commandIds: [],
  };
  const original = JSON.stringify(legacyV1);
  const dir = await mkdtemp(join(tmpdir(), 'oclr-custom-migrate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.json');
  await writeFile(file, original);
  const store = await SessionStore.open(file);
  t.after(() => store.close());
  assert.equal(store.state.schema, 3);
  assert.deepEqual(store.state.match, legacyV1.match);
  assert.deepEqual(store.state.pool, legacyV1.pool);
  assert.deepEqual(store.state.auto, legacyV1.auto);
  assert.equal(store.state.undo.length, 1);
  assert.equal(store.state.activePick?.entryId, 'm1');
  assert.equal(await readFile(file, 'utf8'), original);
  const backup = (await readdir(dir)).find(name => name.endsWith('.bak'));
  assert.ok(backup);
  assert.equal(await readFile(join(dir, backup), 'utf8'), original);
  await store.save(store.state);
  const restored = await SessionStore.open(file);
  t.after(() => restored.close());
  assert.deepEqual(restored.state, store.state);
  assert.equal(send(restored.state, 'undo').match.custom, true);
});

test('custom Pick keeps 7.5 seconds, restarts only on a fresh room map and survives a failed due save', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new SessionStore({ state: setup() });
  t.after(() => store.close());
  await store.command({ id: crypto.randomUUID(), version: store.state.version, type: 'display', payload: { scene: 'mappool' } });
  await store.command({ id: crypto.randomUUID(), version: store.state.version, type: 'apply-pool-action', payload: { entryId: 'm1', action: 'pick', team: 'a' } });
  t.mock.timers.tick(5000);
  await store.tail;
  assert.equal(store.state.scene, 'mappool');
  store.pickScene.observeRoomMap(store.state, 1);
  t.mock.timers.tick(7499);
  await store.tail;
  assert.equal(store.state.scene, 'mappool');
  const save = store.save.bind(store);
  store.save = async () => { throw new Error('test save failure'); };
  t.mock.timers.tick(1);
  await store.tail;
  await Promise.resolve();
  assert.equal(store.state.scene, 'mappool');
  store.save = save;
  t.mock.timers.tick(1000);
  await store.tail;
  await Promise.resolve();
  assert.equal(store.state.scene, 'playing');
  assert.equal(store.state.activePick?.started, false);
});

test('custom source loss resets live run cleanly so later stale Ranking cannot backfill a win', async t => {
  const store = new SessionStore({ state: prepared() });
  t.after(() => store.close());
  await store.frame(frame(1, 1), 1000);
  await store.frame(frame(1, 3), 1500);
  await store.sourceStatus('disconnected');
  await store.frame(frame(1, 4), 2000);
  await store.frame(frame(1, 4), 2500);
  assert.deepEqual(seriesOf(store.state), { a: 0, b: 0 });
  assert.equal(store.state.mapResults.length, 0);
});

test('custom cleared Ranking clients do not swallow the next explicit Pick', async t => {
  let state = send(setup(), 'set-bp-cursor', {
    mode: 'manual',
    current: { kind: 'pick', team: 'a', slot: null },
    queue: [{ kind: 'pick', team: 'b', slot: null }],
  });
  state = send(state, 'apply-pool-action', { entryId: 'm1', action: 'pick', team: 'a' });
  const store = new SessionStore({ state });
  t.after(() => store.close());
  let now = 1000;
  for (const [id, ipc, cleared] of [[1, 1, false], [1, 3, false], [1, 4, false], [1, 4, false], [1, 4, true], [2, 1, true], [2, 1, true]]) {
    await store.frame(frame(id, ipc, cleared), now += 500);
  }
  assert.equal(store.state.activePick?.entryId, 'm2');
  assert.equal(store.state.activePick?.team, 'b');
  assert.deepEqual(seriesOf(store.state), { a: 1, b: 0 });
});

test('custom EX is charged once, refunded on replay-last-map and preserves independent corrections', () => {
  let s = send(prepared(), 'setting', { field: 'exEnabled', value: true });
  s = send(s, 'set-ex', { team: 'a', remaining: { a: 2, b: 2 } });
  s = send(s, 'record-map-result', { entryId: 'm1', winner: 'a' });
  assert.equal(s.ex.remaining.a, 1);
  s = send(s, 'update-map-result', { id: s.mapResults[0].id, winner: 'b' });
  assert.equal(s.ex.remaining.a, 1);
  s = send(s, 'replay-last-map');
  assert.equal(s.ex.remaining.a, 2);
  assert.equal(s.ex.team, 'a');
  s = send(s, 'record-map-result', { entryId: 'm1', winner: 'a' });
  assert.equal(s.ex.remaining.a, 1);
});

test('shared correction controls keep custom configuration and can undo a cleared match', () => {
  let s = send(prepared(), 'set-ban-slot', { team: 'b', slot: 0, entryId: 'm2', empty: false });
  const match = structuredClone(s.match);
  const pool = structuredClone(s.pool);
  const auto = structuredClone(s.auto);
  s = send(s, 'record-map-result', { entryId: 'm1', winner: 'a' });
  s = send(s, 'clear-records');
  assert.deepEqual(s.match, match);
  assert.deepEqual(s.pool, pool);
  assert.deepEqual(s.auto, auto);
  assert.equal(s.mapResults.length, 0);
  s = send(s, 'undo');
  assert.equal(s.mapResults.length, 1);
  assert.equal(s.bans.b[0], 'm2');
});

test('custom Warm-up prevents auto-awarding while enabled', async t => {
  const store = new SessionStore({ state: prepared() });
  t.after(() => store.close());
  await store.command({ id: crypto.randomUUID(), version: store.state.version, type: 'warmup', payload: { enabled: true } });
  await store.frame(frame(1, 1), 1000);
  await store.frame(frame(1, 3), 1500);
  await store.frame(frame(1, 4), 2000);
  await store.frame(frame(1, 4), 2500);
  assert.deepEqual(seriesOf(store.state), { a: 0, b: 0 });
  assert.equal(store.state.mapResults.length, 0);
  assert.equal(store.state.warmup, true);
});

test('custom rules reject OCLR streaming import and stage switches', () => {
  assert.throws(() => send(newCustomSession(), 'import-streaming', {}), /不接入/);
  assert.throws(() => send(newCustomSession(), 'set-stage', { stage: 'group' }), /阶段无效/);
});

test('custom HTTP rejects all OCLR entry points and reports the current source without loading credentials', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'oclr-custom-source-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = await startCustomMatch({ port: 0, guard: false, sessionFile: join(dir, 'session.json') });
  t.after(() => app.stop());
  for (const path of ['/api/oclr/tournaments', '/api/streaming', '/control?desktop-login=s11']) {
    assert.equal((await fetch(app.appUrl + path)).status, 403);
  }
  const obs = await fetch(app.appUrl + '/api/obs');
  assert.equal(obs.status, 200, 'custom startup attaches its local OBS controller');
  assert.equal((await obs.json()).phase, 'off');
  assert.equal((await fetch(app.appUrl + '/api/showcase')).status, 200);
  await app.store.command({ id: crypto.randomUUID(), version: app.store.state.version, type: 'auto', payload: { ...app.store.state.auto, wsUrl: 'ws://127.0.0.1:1/websocket/v2' } });
  const config = await (await fetch(app.appUrl + '/api/config')).json();
  assert.equal(config.authMode, 'custom');
  assert.equal(config.tosuWsUrl, app.store.state.auto.wsUrl);
});

test('launcher tosu is opt-in for restored sessions and leaves manual addresses and initialization intact', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oclr-custom-launcher-tosu-'));
  const sessionFile = join(dir, 'session.json');
  const initialState = () => setup();
  let app;
  try {
    app = await startCustomMatch({ port: 0, guard: false, launcherTosu: true, sessionFile, initialState });
    const configUrl = async () => (await fetch(app.appUrl + '/api/config').then(r => r.json())).tosuWsUrl;
    const select = wsUrl => app.store.command({
      id: crypto.randomUUID(),
      version: app.store.state.version,
      type: 'auto',
      payload: { ...app.store.state.auto, wsUrl },
    });
    const localUrl = 'ws://127.0.0.1:1/websocket/v2';
    await select(localUrl);
    await app.stop();
    app = await startCustomMatch({ port: 0, guard: false, launcherTosu: true, sessionFile });
    app.setLauncherTosuPort(2);
    assert.equal(await configUrl(), localUrl);
    assert.equal(app.store.state.match.bestOf, 9);
    assert.equal(app.store.live.sources.launcherTosu, true);

    await select(null);
    assert.equal(await configUrl(), 'ws://127.0.0.1:2/websocket/v2');
    assert.equal(app.store.state.auto.wsUrl, null);
    app.setLauncherTosuPort(3);
    assert.equal(await configUrl(), 'ws://127.0.0.1:3/websocket/v2');
    app.setLauncherTosuPort(0);
    assert.equal(await configUrl(), '');
    app.setLauncherTosuPort(3);
    await app.store.command({ id: crypto.randomUUID(), version: app.store.state.version, type: 'next-match' });
    assert.equal(app.store.state.auto.wsUrl, '');
    assert.equal(await configUrl(), '');
  } finally {
    await app?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
