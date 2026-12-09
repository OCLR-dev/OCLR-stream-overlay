import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { get } from 'node:http';
import { startSimulation } from '../tools/tosu-simulator/stack.js';
import { seedCommands } from '../tools/tosu-simulator/fixture.js';

async function until(predicate, message, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await delay(30);
  }
  assert.fail(`Timed out: ${message}`);
}

async function boot(t) {
  const stack = await startSimulation({ offlineOclr: true, appPort: 0, wsPort: 0 });
  t.after(() => stack.stop());
  await until(() => stack.store.live.tosu.status === 'live', 'real WebSocket connection');
  return stack;
}

async function simulate(stack, action, patch) {
  const response = await fetch(`${stack.simulatorUrl}/api/simulator/control`, {
    method: 'POST',
    headers: { Origin: stack.simulatorUrl, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, patch }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

async function operator(stack, type, payload = {}) {
  const id = crypto.randomUUID();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch(`${stack.appUrl}/api/session/command`, {
      method: 'POST',
      headers: { Origin: stack.appUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, version: stack.store.state.version, type, payload }),
    });
    const result = await response.json();
    if (response.status === 409 && result.error?.message?.includes('会话已被其他操作更新') && attempt < 4) continue;
    assert.equal(response.status, 200, result.error?.message);
    return result;
  }
}

const snapshot = stack => stack.store.snapshot();
const map = (stack, mapId) => simulate(stack, 'set', { mapId, ipcState: 1 });

async function prepare(stack) {
  await map(stack, 720001);
  await until(() => stack.store.state.bans.a[0], 'automatic Red Ban');
  await map(stack, 730001);
  await until(() => stack.store.state.bans.b[0], 'automatic Blue Ban');
  await map(stack, 710001);
  await until(() => stack.store.state.activePick?.entryId === 'sim-nm1', 'automatic Pick');
}

async function subscribe(base) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/session/events`, { signal: controller.signal });
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const received = [];
  const reading = (async () => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        while (buffer.includes('\n\n')) {
          const boundary = buffer.indexOf('\n\n');
          const event = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (event.startsWith('event: snapshot')) received.push(JSON.parse(event.split('\ndata: ')[1]));
        }
      }
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    }
  })();
  return { received, async close() { controller.abort(); await reading; } };
}

test('real socket follows Roll-generated BP through both first Picks, lobby auto-replace, and second bans without requiring wins', { timeout: 20000 }, async t => {
  const stack = await boot(t);
  await operator(stack, 'next-match');
  await until(() => stack.store.state.auto.profile === 'stable-tourney' &&
    stack.store.state.auto.left === '模拟红队' && stack.store.state.auto.right === '模拟蓝队',
  'room rediscovery after initialization');
  await operator(stack, 'setup', seedCommands()[0][1]);
  await operator(stack, 'set-roll', { a: 83, b: 52, winner: 'a', banFirst: 'a', pickFirst: 'b' });
  assert.equal(stack.store.state.bpCursor.current.team, 'a');

  await map(stack, 720001);
  await until(() => stack.store.state.bans.a[0] === 'sim-hd1', 'Roll-generated first Red Ban');
  await map(stack, 730001);
  await until(() => stack.store.state.bans.b[0] === 'sim-hr1', 'Roll-generated first Blue Ban');
  await map(stack, 710001);
  await until(() => stack.store.state.activePick?.entryId === 'sim-nm1', 'Blue first Pick');
  assert.equal(stack.store.state.activePick.team, 'b');

  // Lobby map switch before Playing auto-replaces activePick & picks!
  await map(stack, 710002);
  await until(() => stack.store.state.activePick?.entryId === 'sim-nm2', 'automatic lobby Pick replacement');
  assert.equal(stack.store.state.picks['sim-nm1'], undefined);
  assert.equal(stack.store.state.picks['sim-nm2'].team, 'b');

  const playNoScoreAndReturn = async () => {
    await simulate(stack, 'set', { ipcState: 3, growing: false });
    await until(() => stack.store.state.scene === 'playing', 'observed Playing');
    await simulate(stack, 'set', { ipcState: 4, left: null, right: null });
    await delay(350);
    await simulate(stack, 'set', { ipcState: 1 });
    await until(() => stack.store.state.scene === 'mappool', 'returned to Mappool');
  };

  await playNoScoreAndReturn();
  assert.equal(stack.store.state.bpCursor.current.team, 'a');
  assert.equal(stack.store.state.bpCursor.current.kind, 'pick');

  await map(stack, 710003);
  await until(() => stack.store.state.activePick?.entryId === 'sim-nm3', 'Red first Pick');
  await playNoScoreAndReturn();
  assert.equal(stack.store.state.bpCursor.current.kind, 'ban');
  assert.equal(stack.store.state.bpCursor.current.slot, 1);

  await map(stack, 710004);
  await until(() => stack.store.state.bans.a[1] === 'sim-nm4', 'Red second Ban');
  await map(stack, 710005);
  await until(() => stack.store.state.bans.b[1] === 'sim-nm5', 'Blue second Ban');
  assert.equal(stack.store.state.bpCursor.current.team, 'b');
  assert.equal(stack.store.state.bpCursor.current.ordinal, 2);

  await map(stack, 710006);
  await until(() => stack.store.state.activePick?.entryId === 'sim-nm6', 'Blue second Pick');
  assert.equal(stack.store.state.activePick.team, 'b');
  assert.deepEqual(snapshot(stack).session.series, { a: 0, b: 0 });
});

test('real tosu-shaped WebSocket drives Ban/Pick, lobby replacement, live scores/chat, Ranking and two output streams', { timeout: 20000 }, async t => {
  const stack = await boot(t);
  const one = await subscribe(stack.appUrl);
  const two = await subscribe(stack.appUrl);
  t.after(async () => { await one.close(); await two.close(); });

  const raw = await (await fetch(`${stack.simulatorUrl}/json/v2`)).json();
  assert.equal(raw.simulation, true);
  assert.equal(raw.tourney.clients.length, 8);
  assert.equal(stack.simulator.clients.size, 1);

  await prepare(stack);
  assert.equal(stack.store.state.bans.a[0], 'sim-hd1');
  assert.equal(stack.store.state.bans.b[0], 'sim-hr1');
  assert.equal(stack.store.state.scene, 'mappool');

  await map(stack, 710002);
  await until(() => stack.store.state.activePick?.entryId === 'sim-nm2', 'auto lobby replace');

  await simulate(stack, 'set', { ipcState: 3 });
  await until(() => stack.store.state.scene === 'playing', 'automatic Playing display');
  const firstScore = stack.store.live.tosu.data.tourney.totalScore.left;
  await until(() => stack.store.live.tosu.data.tourney.totalScore.left > firstScore, 'ongoing score updates');
  const live = stack.store.live.tosu.data.tourney;
  assert.equal(live.players.filter(p => p.side === 'left').reduce((sum, p) => sum + p.score, 0), live.totalScore.left);
  assert.ok(live.chat.some(line => line.message.includes('Playing')));

  await simulate(stack, 'set', { ipcState: 4, left: 1234567, right: 1100000 });
  await until(() => stack.store.state.mapResults.length === 1, 'automatic win from real socket frames');
  assert.equal(stack.store.state.scene, 'playing');
  assert.deepEqual(snapshot(stack).session.series, { a: 1, b: 0 });
  assert.equal(stack.store.state.mapResults[0].source, 'tosu');
  await until(() => one.received.some(s => s.session.series.a === 1) && two.received.some(s => s.session.series.a === 1), 'both output streams');

  const version = stack.store.state.version;
  await delay(650);
  assert.equal(stack.store.state.version, version, 'stable Ranking does not award again');

  const resultId = stack.store.state.mapResults[0].id;
  await operator(stack, 'update-map-result', { id: resultId, winner: 'b' });
  assert.deepEqual(snapshot(stack).session.series, { a: 0, b: 1 });
  await operator(stack, 'set-series', { a: 2, b: 2 });
  await delay(650);
  assert.deepEqual(snapshot(stack).session.series, { a: 2, b: 2 });
  await until(() => one.received.some(s => s.session.series.a === 2 && s.session.series.b === 2) &&
    two.received.some(s => s.session.series.a === 2 && s.session.series.b === 2), 'correction synced to both outputs');
  assert.ok(stack.simulator.framesSent >= 20);
});

test('real socket updates Playing map parameters and clears absent fields over SSE', async t => {
  const stack = await boot(t);
  const stream = await subscribe(stack.appUrl);
  t.after(() => stream.close());
  await prepare(stack);
  await simulate(stack, 'set', { ipcState: 3, growing: false });
  await until(() => stack.store.state.scene === 'playing', 'Playing');
  const mapData = () => stack.store.live.tosu.data.beatmap;
  assert.equal(mapData().stats.stars.total, 6.2);
  const version = stack.store.state.version;
  await simulate(stack, 'set', { mapParams: 'changed' });
  await until(() => stream.received.some(s => s.live.tosu.data?.beatmap.stats?.stars.total === 7.35), 'parameter update over SSE');
  assert.equal(stack.store.state.version, version, 'metadata update does not advance match state');
  await simulate(stack, 'set', { mapParams: 'missing' });
  await until(() => mapData().stats === null, 'missing stats clear previous values');
  await simulate(stack, 'set', { mapParams: 'zero' });
  await until(() => mapData().stats?.stars.total === 0, 'explicit zero values');
});

test('real socket invalid frames, pause and undo never consume old map changes', { timeout: 15000 }, async t => {
  const stack = await boot(t);
  await simulate(stack, 'set', { invalid: true });
  await until(() => stack.store.live.tosu.status === 'invalid-data', 'normalizer rejects raw error frames');
  await map(stack, 730001);
  await delay(300);
  assert.equal(stack.store.state.bans.a[0], null);
  await simulate(stack, 'set', { invalid: false });
  await until(() => stack.store.live.tosu.status === 'live', 'valid raw frames resume');
  await delay(500);
  assert.equal(stack.store.state.bans.a[0], null);

  await operator(stack, 'pause', { kind: 'tactical', team: 'a' });
  assert.equal(stack.store.state.pauseTeam, 'a');
  await map(stack, 710001);
  await delay(650);
  assert.equal(stack.store.state.scene, 'pause');
  assert.equal(stack.store.state.bans.a[0], null);

  await operator(stack, 'resume');
  assert.equal(stack.store.state.pauseTeam, null);
  await delay(250);
  await map(stack, 720001);
  await until(() => stack.store.state.bans.a[0] === 'sim-hd1', 'new map after resume');
  await operator(stack, 'undo');
  await delay(650);
  assert.equal(stack.store.state.bans.a[0], null);
});

test('real WebSocket disconnect/reconnect and five-second silence establish fresh baselines without replaying Ranking', { timeout: 22000 }, async t => {
  const stack = await boot(t);
  await prepare(stack);
  await simulate(stack, 'set', { ipcState: 3 });
  await until(() => stack.store.state.scene === 'playing', 'Playing');
  await simulate(stack, 'set', { silent: true, ipcState: 4, left: 900000, right: 1200000 });
  await until(() => stack.store.live.tosu.status === 'stale', 'real default 5s stale timeout', 6500);
  const originalConnections = stack.simulator.connections;
  await until(() => stack.simulator.connections > originalConnections, 'reconnect to silent endpoint', 3000);
  await simulate(stack, 'set', { silent: false });
  await until(() => stack.store.live.tosu.status === 'live', 'frames resume at Ranking');
  await delay(650);
  assert.equal(stack.store.state.scene, 'playing');
  assert.deepEqual(snapshot(stack).session.series, { a: 0, b: 0 });
  const beforeDrop = stack.simulator.connections;
  await simulate(stack, 'disconnect');
  await until(() => stack.simulator.connections > beforeDrop && stack.store.live.tosu.status === 'live', 'socket closes then reconnects', 3500);
  await delay(650);
  assert.deepEqual(snapshot(stack).session.series, { a: 0, b: 0 });
});

test('real socket mid-game abort recovers with zero operator action; Panic and late valid totals still award cleanly', { timeout: 18000 }, async t => {
  const stack = await boot(t);
  await prepare(stack);
  await simulate(stack, 'set', { ipcState: 3 });
  await until(() => stack.store.state.scene === 'playing', 'Playing');

  // Mid-game abort back to Idle + stale Ranking -> must NOT award
  await simulate(stack, 'set', { ipcState: 1 });
  await delay(250);
  await simulate(stack, 'set', { ipcState: 4, left: 1000000, right: 0 });
  await delay(650);
  assert.deepEqual(snapshot(stack).session.series, { a: 0, b: 0 });

  // Zero-action restart + Panic + late valid totals -> awards cleanly once!
  await simulate(stack, 'set', { ipcState: 1 });
  await delay(250);
  await simulate(stack, 'set', { ipcState: 3 });
  await until(() => Boolean(stack.store.automation.activeRun), 'rematch Playing');
  await simulate(stack, 'panic');
  await until(() => !stack.simulator.demo && stack.simulator.room.ipcState === 3, 'simulated spectators recover');

  await simulate(stack, 'set', { ipcState: 4, left: null, right: null });
  await delay(400);
  assert.deepEqual(snapshot(stack).session.series, { a: 0, b: 0 });
  await simulate(stack, 'set', { left: 100, right: 100 });
  await delay(400);
  assert.deepEqual(snapshot(stack).session.series, { a: 0, b: 0 });
  await simulate(stack, 'set', { left: 0, right: 900000 });
  await until(() => stack.store.state.mapResults.length === 1, 'late valid totals award exactly once');
  assert.deepEqual(snapshot(stack).session.series, { a: 0, b: 1 });
});

test('simulator writes and WebSocket upgrades stay local and never serve private files', { timeout: 10000 }, async t => {
  const stack = await boot(t);
  assert.equal((await fetch(`${stack.simulatorUrl}/api/simulator/control`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
  assert.equal((await fetch(`${stack.simulatorUrl}/.env.local`)).status, 404);
  assert.equal((await fetch(`${stack.appUrl}/.local/session.json`)).status, 404);
  const response = await fetch(`${stack.appUrl}/api/config`);
  const config = await response.json();
  assert.equal(config.tosuWsUrl, stack.simulator.wsUrl);
  assert.equal(config.authMode, 'anonymous');
  assert.ok(!('key' in config));
});

test('rapid reset during scripted playback is serialized and leaves a usable fresh simulated match', { timeout: 10000 }, async t => {
  const stack = await boot(t);
  await simulate(stack, 'demo');
  await Promise.all([simulate(stack, 'reset'), simulate(stack, 'reset')]);
  assert.equal(stack.simulator.demo, null);
  assert.equal(stack.store.state.mapResults.length, 0);
  assert.deepEqual(snapshot(stack).session.series, { a: 0, b: 0 });
  await map(stack, 720001);
  await until(() => stack.store.state.bans.a[0] === 'sim-hd1', 'new match remains usable');
});

test('simulator allows direct document navigation but blocks cross-site data requests', async t => {
  const stack = await boot(t);
  const status = path => new Promise((resolve, reject) => {
    get(stack.simulatorUrl + path, { headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(await status('/'), 200);
  assert.equal(await status('/json/v2'), 403);
});

test('EX Pick settles 6-slot score once even when retained slot 7 reverses native lead', async t => {
  const stack = await boot(t);
  const wire = stack.simulator.wire.bind(stack.simulator);
  stack.simulator.wire = () => {
    const frame = JSON.parse(wire());
    if (frame.tourney?.ipcState === 4) {
      frame.tourney.clients.find(client => client.ipcId === 7).play.score = 1_000_000;
      frame.tourney.totalScore.right = 1_825_000;
    }
    return JSON.stringify(frame);
  };
  await operator(stack, 'apply-pool-action', { entryId: 'sim-nm2', action: 'pick', team: 'b' });
  await operator(stack, 'set-ex', { team: 'a', remaining: { a: 2, b: 2 } });
  await map(stack, 710002);
  await until(() => stack.store.live.tosu.data.beatmap.id === 710002, 'room map matches the Pick');
  await simulate(stack, 'set', { ipcState: 3 });
  await until(() => Boolean(stack.store.automation.activeRun), 'observed start');
  await simulate(stack, 'set', { ipcState: 4, left: 1200000, right: 1100000 });
  await until(() => stack.store.state.mapResults.length === 1, 'automatic EX result');
  await delay(650);
  const result = stack.store.state.mapResults[0];
  assert.equal(result.entryId, 'sim-nm2');
  assert.equal(result.source, 'tosu');
  assert.deepEqual(result.finalScore, { a: 900_000, b: 825_000 });
  assert.deepEqual(result.scoreCalculation.rawTotalScore, { left: 1_200_000, right: 1_825_000 });
  assert.deepEqual(snapshot(stack).session.series, { a: 1, b: 0 });
  assert.deepEqual(stack.store.state.ex.remaining, { a: 1, b: 2 });
});
