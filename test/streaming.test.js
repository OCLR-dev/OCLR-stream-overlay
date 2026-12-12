import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StreamingSource, validateStreaming } from '../server/streaming.js';
import { createOverlayServer, readBoundedJson } from '../server/app.js';
import { SessionStore } from '../server/session/store.js';
const token = 'oclr_stream_' + 'x'.repeat(43);
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const empty = () => ({ data: { nextFixture: null, stage: null, mappools: [] }, meta: { apiVersion: '1' } });
const fixture = () => ({ ...empty(), data: {
  nextFixture: { id: id(1), label: 'Match', roundName: 'Literal round', roundId: id(2), stageId: id(3), stage: 'knockout',
    status: 'scheduled', result: null, scheduledAt: '2026-11-01T00:00:00Z', pool: null,
    home: { label: 'home', team: { id: id(4), name: 'Red' } }, away: { label: 'away', team: { id: id(5), name: 'Blue' } } },
  stage: { id: id(3), kind: 'knockout', round: { id: id(2), name: 'Literal round', scoringRules: {
    mode: 'osu', teamType: 'team-vs', playersPerTeam: 4, series: { type: 'first_to', wins: 7 } } } }, mappools: [],
} });
function exhibitionFixture(series, scoring = {}) {
  const body = fixture();
  const { nextFixture, stage } = body.data;
  Object.assign(nextFixture, { stage: 'exhibition', label: 'Showmatch', roundName: 'Open exhibition', pool: { id: id(6), name: 'Show pool' } });
  for (const [side, name] of [['home', 'Crimson'], ['away', 'Azure']]) {
    nextFixture[side].team = { ...nextFixture[side].team, name, exhibition: true, avatarKey: null };
    nextFixture[side].label = name;
  }
  stage.kind = 'exhibition';
  stage.round.name = nextFixture.roundName;
  stage.round.scoringRules = series ? { ...stage.round.scoringRules, playersPerTeam: 2, series,
    aggregation: 'sum', failedScorePolicy: 'include', tiedMapPolicy: 'count_as_draw', ...scoring } : null;
  body.data.mappools = [{ ...nextFixture.pool, entries: [1, 2, 3].map(position => ({
    id: id(10 + position), beatmapId: 100 + position, category: 'NM', position, metadata: null,
  })) }];
  return body;
}
const response = (body = empty(), status = 200, headers = {}) => new Response(JSON.stringify(body), { status,
  headers: { 'X-OCLR-Read-Contract': '1.4.0', ...headers } });
function source(fetchImpl) {
  const jobs = [];
  const s = new StreamingSource({ backend: 'https://oclr.org', fetchImpl, readJson: readBoundedJson,
    schedule: (fn, ms) => { jobs.push({ fn, ms }); return jobs.length; }, cancel: () => {} });
  return { s, jobs };
}

test('dedicated read has no cookies or Origin, preserves empty assignment, polls at 15s and keeps secret out of snapshots', async () => {
  const { s, jobs } = source(async (url, options) => {
    assert.equal(url, `https://oclr.org/api/v1/streaming/tournaments/s11/next?afterFixtureId=${id(1)}`);
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.headers.Origin, undefined);
    assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error');
    return response();
  });
  await s.connect({ edition: 's11', token, afterFixtureId: id(1) });
  assert.equal(s.state.status, 'ready'); assert.equal(s.state.data.nextFixture, null);
  assert.equal(jobs[0].ms, 15000); assert.ok(!JSON.stringify(s).includes(token));
  s.disconnect(); assert.equal(s.state.data, null);
});

test('401/403 clear source, stop polling and never fall back; 429 and 503 back off', async () => {
  for (const status of [401, 403, 404, 429, 503]) {
    const { s, jobs } = source(async () => response({}, status, { 'Retry-After': '75' }));
    await s.connect({ edition: 's11', token });
    assert.equal(s.state.data, null);
    if (status < 429) assert.equal(jobs.length, 0);
    else assert.ok(jobs[0].ms >= (status === 429 ? 75000 : 30000));
    assert.equal(s.authorizedEdition(), null);
  }
});

test('invalid contract, oversized JSON and malformed/cross-linked data never become ready', async () => {
  const bad = fixture(); bad.data.stage.round.id = id(99);
  const badPool = fixture(); badPool.data.mappools = [{ id: id(99), name: 'foreign pool', entries: [] }];
  for (const res of [response(empty(), 200, { 'X-OCLR-Read-Contract': '1.3.0' }), response(bad), response(badPool),
    new Response(' '.repeat(2 * 1024 * 1024 + 1), { headers: { 'X-OCLR-Read-Contract': '1.4.0' } })]) {
    const { s } = source(async () => res); await s.connect({ edition: 's11', token });
    assert.equal(s.state.status, 'stale'); assert.equal(s.state.data, null);
  }
  assert.throws(() => validateStreaming({ data: { nextFixture: null, stage: {}, mappools: [] }, meta: { apiVersion: '1' } }));
});

test('disconnect/reconnect discards a late response from previous credential', async () => {
  let finish;
  const { s } = source(() => new Promise(resolve => { finish = resolve; }));
  const pending = s.connect({ edition: 's11', token }); s.disconnect(); finish(response(fixture())); await pending;
  assert.equal(s.state.status, 'disconnected'); assert.equal(s.state.data, null);
});

test('explicit import copies authoritative scoring, no roster/result guesses; polling never changes a match', async () => {
  const { s } = source(async url => response(new URL(url).search ? empty() : fixture()));
  const store = new SessionStore();
  await s.connect({ edition: 's11', token });
  assert.equal(store.state.match.fixtureId, null);
  await store.command(s.importCommand({ id: 'import-1', version: store.state.version, fixtureId: id(1) }));
  assert.equal(store.state.match.stage, 'final'); assert.equal(store.state.match.provenance, 'oclr-streaming');
  assert.equal(store.state.match.roundName, 'Literal round');
  assert.deepEqual(store.state.match.teams.a.roster, []); assert.equal(store.state.mapResults.length, 0);
  const before = structuredClone(store.state);
  await assert.rejects(store.command(s.importCommand({ id: 'import-2', version: store.state.version, fixtureId: id(1) })), /初始化/);
  assert.deepEqual(store.state, before);
  s.disconnect(); assert.deepEqual(store.state, before);
  const restored = new SessionStore({ state: JSON.parse(JSON.stringify(store.state)) });
  assert.equal(restored.snapshot().session.match.roundName, 'Literal round');
  const { roundName, ...match } = restored.state.match;
  await restored.command({ id: 'same-fixture', version: restored.state.version, type: 'update-setup',
    payload: { ...match, pool: [] } });
  assert.equal(restored.snapshot().session.match.roundName, roundName);
  await restored.command({ id: 'different-fixture', version: restored.state.version, type: 'update-setup',
    payload: { ...match, fixtureId: id(99), pool: [] } });
  assert.equal(restored.snapshot().session.match.roundName, undefined);
  restored.close();
  store.close();
});

test('unknown scoring preserves manual setup while fixed-map scoring cannot import', async () => {
  for (const rules of [null, { mode: 'osu', teamType: 'team-vs', playersPerTeam: 4, series: { type: 'fixed_maps', count: 8 } }]) {
    const body = fixture(); body.data.stage.round.scoringRules = rules;
    const { s } = source(async url => response(new URL(url).search ? empty() : body)); await s.connect({ edition: 's11', token });
    assert.equal(s.state.status, 'ready');
    if (rules) assert.throws(() => s.importCommand({ fixtureId: id(1) }), /赛制/);
    else assert.equal(s.importCommand({ fixtureId: id(1) }).payload.stage, null);
  }
});

test('an open exhibition imports from a mixed task page and counts fixed-map draws without inventing a winner', async () => {
  const body = exhibitionFixture({ type: 'fixed_maps', count: 3, allowDraw: true });
  body.data.nextFixture.id = id(7);
  const { s } = source(async url => {
    const anchor = new URL(url).searchParams.get('afterFixtureId');
    return response(anchor === id(1) ? body : anchor ? empty() : fixture(), 200, { 'X-OCLR-Read-Contract': '1.29.0' });
  });
  const store = new SessionStore();
  let commandId = 0;
  const command = (type, payload = {}) => store.command({ id: `exhibition-${++commandId}`, version: store.state.version, type, payload });
  await s.connect({ edition: 's11', token });
  assert.deepEqual(s.snapshot().tasks.map(task => task.nextFixture.id), [id(1), id(7)]);
  assert.equal(s.snapshot().tasks[1].nextFixture.exhibition, true);
  s.select(id(7));
  await store.command(s.importCommand({ id: 'exhibition-import', version: 0, fixtureId: id(7) }));
  const { match } = store.state;
  assert.equal(match.stage, 'exhibition');
  assert.equal(match.mode, '2v2');
  assert.equal(match.exhibition.roundName, 'Open exhibition');
  assert.deepEqual(match.teams, { a: { id: id(4), name: 'Crimson', avatarKey: null, roster: [] }, b: { id: id(5), name: 'Azure', avatarKey: null, roster: [] } });
  assert.deepEqual(store.state.pool.map(e => e.beatmapId), [101, 102, 103]);
  await command('set-roll', { winner: 'a', pickFirst: 'a', banFirst: 'a' });
  assert.equal(store.state.bpCursor.current.kind, 'pick', 'explicit Roll first-Pick starts exhibition picks without inventing bans');
  assert.equal(store.state.bpCursor.current.team, 'a');
  assert.ok(store.state.bpCursor.queue.every(action => action.kind === 'pick'));
  await assert.rejects(command('set-stage', { stage: 'group' }), /初始化表演赛/);
  // set-series clamps fixed_maps to count (a + b + drawn <= 3)
  await command('set-series', { a: 2, b: 2 });
  assert.deepEqual(store.state.series, { a: 2, b: 1 });
  await command('set-series', { a: 0, b: 0 });
  await assert.rejects(command('winner', { team: 'a' }), /尚未确认/);
  for (const [index, winner] of ['a', 'b', null].entries()) {
    await command('apply-pool-action', { entryId: id(11 + index), action: 'pick', team: 'a' });
    await command('record-map-result', { entryId: id(11 + index), winner });
  }
  assert.deepEqual(store.snapshot().session.exhibition, { limit: 3, played: 3, complete: true, winner: null, draw: true });
  assert.deepEqual(store.snapshot().session.series, { a: 1, b: 1 });
  await command('winner', { team: null });
  assert.equal(store.state.scene, 'victory');
  assert.equal(store.state.winner, null);
  assert.equal(store.state.winnerConfirmed, true);
  await command('update-map-result', { id: store.state.mapResults.at(-1).id, winner: 'b' });
  assert.equal(store.snapshot().session.exhibition.winner, 'b');
  assert.equal(store.state.winnerConfirmed, false);
  await command('winner', { team: 'b' });
  assert.equal(store.state.winner, 'b');
  assert.equal(store.state.winnerConfirmed, true);
  await command('next-match');
  assert.equal(store.state.match.stage, 'group');
  assert.equal(store.state.match.exhibition, undefined);
  assert.equal(store.snapshot().session.exhibition, undefined);
});

test('first-to and missing exhibition rules remain distinct from the official target', async () => {
  for (const series of [{ type: 'first_to', wins: 3 }, null]) {
    const body = exhibitionFixture(series, { playersPerTeam: 1, teamType: 'head-to-head' });
    if (!series) body.data.stage = null;
    const { s } = source(async url => response(new URL(url).search ? empty() : body));
    await s.connect({ edition: 's11', token });
    const store = new SessionStore();
    await store.command(s.importCommand({ id: 'import', version: 0, fixtureId: id(1) }));
    assert.equal(store.state.match.stage, 'exhibition');
    assert.equal(store.state.match.mode, series ? '1v1' : '4v4');
    assert.equal(store.state.match.exhibition.autoResults, false);
    assert.deepEqual(store.state.match.exhibition.series, series);
    if (series) {
      await store.command({ id: 'tie-score', version: 1, type: 'set-series', payload: { a: 3, b: 3 } });
      assert.equal(store.snapshot().session.exhibition.winner, null, 'tied target has no unambiguous winner');
    }
    await store.command({ id: 'score', version: store.state.version, type: 'set-series', payload: { a: 3, b: 1 } });
    assert.equal(store.snapshot().session.exhibition.winner, series ? 'a' : null);
    assert.equal(store.snapshot().session.exhibition.complete, !!series);
  }
  const mismatched = exhibitionFixture({ type: 'first_to', wins: 3 });
  mismatched.data.stage.kind = 'knockout';
  assert.throws(() => validateStreaming(mismatched), /INVALID_RESPONSE/);
});

test('automatic exhibition wins require a supported total and the configured number of players on each side', async () => {
  for (const [aggregation, teamSize, expected] of [['sum', 2, 1], ['sum', 1, 0], ['average', 2, 0]]) {
    const body = exhibitionFixture({ type: 'first_to', wins: 1 }, { aggregation });
    const { s } = source(async url => response(new URL(url).search ? empty() : body));
    await s.connect({ edition: 's11', token });
    const store = new SessionStore();
    await store.command(s.importCommand({ id: 'import', version: 0, fixtureId: id(1) }));
    await store.command({ id: 'pick', version: 1, type: 'apply-pool-action', payload: { entryId: id(11), action: 'pick', team: 'a' } });
    const players = ['left', 'right'].flatMap((side, team) => Array.from({ length: teamSize }, (_, index) => ({
      side, osuId: team * 10 + index + 1, score: (team === 0 ? 900 : 800) / teamSize,
    })));
    for (const [index, ipcState] of [1, 3, 4, 4, 4].entries()) {
      await store.frame({ beatmap: { id: 101 }, tourney: { ipcState, teams: { left: 'Crimson', right: 'Azure' },
        totalScore: { left: 900, right: 800 }, players } }, 1000 + 500 * index);
    }
    const { session } = store.snapshot();
    assert.equal(session.mapResults.length, expected);
    assert.deepEqual(session.series, { a: expected, b: 0 });
    assert.equal(session.exhibition.complete, !!expected);
  }
});

test('local credential endpoint enforces same-origin JSON, redacts upstream errors and never persists secret', async t => {
  const store = new SessionStore();
  const config = { port: 0, backend: 'https://oclr.org', origin: 'http://localhost:3000' };
  const server = createOverlayServer(config, async url => response(new URL(url).search ? empty() : fixture()), undefined, store);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); config.port = server.address().port;
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${config.port}`;
  const getHealth = () => fetch(base + '/api/health').then(result => result.json());
  const post = (body, origin = base) => fetch(`${base}/api/streaming`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await getHealth()).authorizedEdition, null);
  assert.equal((await post({ action: 'connect', edition: 's11', token }, 'https://evil.example')).status, 403);
  assert.equal((await post({ action: 'connect', edition: 's12', token })).status, 200);
  assert.equal((await getHealth()).authorizedEdition, 's12');
  assert.equal((await post({ action: 'connect', edition: 's13', token })).status, 200);
  assert.equal((await getHealth()).authorizedEdition, 's13');
  for (const path of ['/api/session', '/api/config', '/api/streaming', '/api/health']) assert.ok(!(await (await fetch(base + path)).text()).includes(token));
  assert.ok(!JSON.stringify(store.state).includes(token));
  assert.equal((await post({ action: 'import', id: 'http-import', version: 0, fixtureId: id(1) })).status, 200);
  assert.equal(store.state.match.fixtureId, id(1));
  assert.equal((await fetch(`${base}/api/streaming?token=x`)).status, 400);
  assert.equal((await post({ action: 'disconnect' })).status, 200);
  assert.equal((await getHealth()).authorizedEdition, null);
  assert.equal(store.state.match.fixtureId, id(1));
});

test('linked public pool is normalized without extra/private upstream fields', () => {
  const body = fixture(); const poolId = id(10);
  body.data.nextFixture.pool = { id: poolId, name: 'Published pool' };
  body.data.mappools = [{ id: poolId, name: 'Published pool', privateNote: 'must not copy', entries: [{
    id: id(11), category: 'NM', position: 1, beatmapId: 123, metadata: { setId: 12, title: 'Title', artist: 'Artist', difficulty: 'Difficulty' },
  }, ...[['DT', 1], ['HD', 1], ['HR', 10], ['HR', 2], ['FM', 1], ['TB', 1]].map(([category, position], i) => ({
    id: id(12 + i), category, position, beatmapId: 124 + i, metadata: null,
  }))] }];
  const data = validateStreaming(body);
  assert.deepEqual(data.mappools[0].entries.map(e => e.label), ['NM1', 'HD1', 'HR2', 'HR10', 'DT1', 'FM1', 'TB1']);
  assert.equal(data.mappools[0].entries[0].setId, 12);
  assert.ok(!JSON.stringify(data).includes('privateNote'));
});

test('import checks current version and refuses stale or changed assignment', async () => {
  const { s } = source(async url => response(new URL(url).search ? empty() : fixture())); await s.connect({ edition: 's11', token });
  assert.throws(() => s.importCommand({ fixtureId: id(99) }), /有效/);
  s.state.updatedAt = new Date(Date.now() - 31000).toISOString();
  assert.equal(s.authorizedEdition(), null);
  assert.throws(() => s.importCommand({ fixtureId: id(1) }), /有效/);
});

test('missing stage remains selectable without inferred scoring', async () => {
  const body = fixture(); body.data.stage = null;
  const { s } = source(async url => response(new URL(url).search ? empty() : body)); await s.connect({ edition: 's11', token });
  assert.equal(s.state.status, 'ready'); assert.equal(s.state.data.stage, null);
  assert.equal(s.importCommand({ fixtureId: id(1) }).payload.stage, null);
});

test('initialize archives match domain and permits explicit next import without losing undo', async () => {
  const { s } = source(async url => response(new URL(url).search ? empty() : fixture())); await s.connect({ edition: 's11', token });
  const store = new SessionStore();
  await store.command(s.importCommand({ id: 'first', version: 0, fixtureId: id(1) }));
  await store.command({ id: 'initialize', version: 1, type: 'next-match', payload: {} });
  await store.command(s.importCommand({ id: 'second', version: 2, fixtureId: id(1) }));
  assert.equal(store.state.match.fixtureId, id(1)); assert.ok(store.snapshot().session.canUndo);
});

test('confirmed task switch archives and imports as one transition, with no reset on rejection', async t => {
  let selectedFixture = id(1);
  const { s } = source(async url => {
    const body = fixture();
    body.data.nextFixture.id = selectedFixture;
    return response(new URL(url).search ? empty() : body);
  });
  await s.connect({ edition: 's11', token });
  const dir = await mkdtemp(join(tmpdir(), 'oclr-stream-task-switch-'));
  const file = join(dir, 'session.json');
  const store = new SessionStore({ file });
  t.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true }); });
  assert.equal(store.snapshot().streamingImportNeedsInitialization, false);
  await store.command(s.importCommand({ id: 'first', version: 0, fixtureId: selectedFixture }));
  const before = structuredClone(store.state);
  assert.equal(store.snapshot().streamingImportNeedsInitialization, true);
  assert.equal(store.state.match.fixtureId, id(1));

  selectedFixture = id(42);
  await s.connect({ edition: 's11', token });
  const useTask = confirmedMatchId => s.importCommand({ id: 'switch', version: before.version, fixtureId: selectedFixture, confirmedMatchId });
  await assert.rejects(store.command(useTask()), /先初始化并存档/);
  await assert.rejects(store.command(useTask('previous-match')), /比赛已切换/);
  const staleVersion = { ...useTask(before.id), version: before.version - 1 };
  await assert.rejects(store.command(staleVersion), /会话已被其他操作更新/);
  assert.throws(() => s.importCommand({ fixtureId: id(1), confirmedMatchId: before.id }), /有效的直播任务/);
  const bad = useTask(before.id);
  bad.payload.teams = { ...bad.payload.teams, a: { ...bad.payload.teams.a, name: '' } };
  await assert.rejects(store.command(bad), /双方队名/);
  assert.deepEqual(store.state, before);

  const archivePath = join(dir, 'archive', `${before.id}-${before.version}.json`);
  await assert.rejects(readFile(archivePath), { code: 'ENOENT' });
  const archive = store.archive.bind(store);
  store.archive = async () => { throw new Error('synthetic archive failure'); };
  await assert.rejects(store.command(useTask(before.id)), /synthetic archive failure/);
  assert.deepEqual(store.state, before);
  store.archive = archive;

  const request = useTask(before.id);
  await store.command(request);
  assert.notEqual(store.state.id, before.id);
  assert.equal(store.state.version, before.version + 1);
  assert.equal(store.state.match.fixtureId, id(42));
  assert.equal(store.state.scene, 'waiting');
  assert.deepEqual(JSON.parse(await readFile(archivePath, 'utf8')), before);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).match.fixtureId, id(42));
  await store.command(request);
  assert.equal(store.state.version, before.version + 1);

  await store.command({ id: 'undo-switch', version: store.state.version, type: 'undo', payload: {} });
  assert.equal(store.state.id, before.id);
  assert.deepEqual(store.state.match, before.match);
});

test('one-time automatic handoff validates state and edition, rejects replay and cancellation', async () => {
  const { s } = source(async () => response());
  const login = s.beginAuthorization('s11', 'http://127.0.0.1:3001');
  assert.equal(new URL(login.authorizationUrl).pathname, '/streaming/s11/connect');
  assert.ok(!JSON.stringify(s.snapshot()).includes(login.state));
  await assert.rejects(s.completeAuthorization({ edition: 's10', state: login.state, token }), /过期/);
  await assert.rejects(s.completeAuthorization({ edition: 's11', state: 'z'.repeat(43), token }), /过期/);
  await s.completeAuthorization({ edition: 's11', state: login.state, token });
  assert.equal(s.state.status, 'ready');
  await assert.rejects(s.completeAuthorization({ edition: 's11', state: login.state, token }), /过期/);
  const cancel = s.beginAuthorization('s11', 'http://localhost:3001'); s.disconnect();
  await assert.rejects(s.completeAuthorization({ ...cancel, token }), /过期/);
  assert.throws(() => s.beginAuthorization('s11', 'https://evil.example'));
});

test('assigned tasks can be selected independently, pagination stays read-only', async () => {
  let job;
  const s = new StreamingSource({ backend: 'https://oclr.org', readJson: readBoundedJson,
    fetchImpl: async url => {
      const anchor = new URL(url).searchParams.get('afterFixtureId');
      const n = anchor ? Number(anchor.slice(-12)) + 1 : 1;
      if (n > 7) return response();
      const body = fixture(); body.data.nextFixture.id = id(n); body.data.nextFixture.label = `Task ${n}`;
      return response(body);
    }, schedule: (fn) => { job = fn; return 1; }, cancel: () => {} });
  await s.connect({ edition: 's11', token });
  assert.equal(s.state.tasks.length, 5); assert.equal(s.state.hasMore, true);
  s.select(id(3)); assert.equal(s.importCommand({ fixtureId: id(3) }).payload.fixtureId, id(3));
  assert.throws(() => s.select(id(99)), /有效|任务/);
  await s.page(id(5)); assert.equal(s.state.tasks.length, 2); assert.equal(s.state.hasMore, false);
  assert.equal(s.state.data.nextFixture.id, id(6));
  s.select(id(7)); assert.equal(s.state.data.nextFixture.id, id(7));
  await s.page(null); assert.equal(s.state.data.nextFixture.id, id(1));
  assert.equal(typeof job, 'function');
  s.disconnect(); assert.equal(s.state.tasks.length, 0);
});

test('unknown scoring task imports with explicit manual stage and mode preserved', async () => {
  const body = fixture(); body.data.stage = null;
  const { s } = source(async url => response(new URL(url).search ? empty() : body));
  await s.connect({ edition: 's11', token });
  const store = new SessionStore(); store.state.match.stage = 'elimination'; store.state.match.mode = '3v3';
  await store.command(s.importCommand({ id: 'missing-rules', version: 0, fixtureId: id(1) }));
  assert.equal(store.state.match.stage, 'elimination'); assert.equal(store.state.match.mode, '3v3');
});

test('streaming team image versions survive explicit import without copying arbitrary media URLs', async () => {
  const body = fixture();
  body.data.nextFixture.home.team.avatarKey = id(40);
  body.data.nextFixture.home.team.avatarUrl = 'https://untrusted.invalid/image';
  body.data.nextFixture.away.team.avatarKey = id(50);
  const { s } = source(async url => response(new URL(url).search ? empty() : body));
  const store = new SessionStore();
  await s.connect({ edition: 's11', token });
  await store.command(s.importCommand({ id: 'images', version: 0, fixtureId: id(1) }));
  assert.deepEqual(store.snapshot().session.match.teams, {
    a: { id: id(4), name: 'Red', avatarKey: id(40), roster: [] },
    b: { id: id(5), name: 'Blue', avatarKey: id(50), roster: [] },
  });
  s.disconnect(); store.close();
});

test('streaming accepts absent/null image versions and rejects malformed image keys', () => {
  for (const key of [undefined, null, id(40)]) {
    const body = fixture(); body.data.nextFixture.home.team.avatarKey = key;
    assert.equal(validateStreaming(body).nextFixture.home.avatarKey, key ?? null);
  }
  for (const key of ['', 42, {}, '../private', 'https://example.com/image', 'x'.repeat(1000)]) {
    const body = fixture(); body.data.nextFixture.home.team.avatarKey = key;
    assert.throws(() => validateStreaming(body), /INVALID_RESPONSE/);
  }
});

test('streaming imports published roles and manual lineup changes replace only that team’s registered roster', async () => {
  const publicTeams = {
    meta: { apiVersion: '1' },
    data: [
      {
        id: id(4),
        name: 'Red',
        captainId: 1001,
        members: [
          { osuId: 1001, username: 'Red_Captain' },
          { osuId: 1002, username: 'Red_Two' },
          { osuId: 1003, username: 'Red_Three' },
          { osuId: 1004, username: 'Red_Four' },
          { osuId: 1005, username: 'Red_Five' },
          { osuId: 1006, username: 'Red_Six' },
        ],
      },
      {
        id: id(5),
        name: 'Blue',
        captainId: 2002,
        members: [
          { osuId: 2001, username: 'Blue_Captain' },
          { osuId: 2002, username: 'Blue_Two' },
          { osuId: 2003, username: 'Blue_Three' },
          { osuId: 2004, username: 'Blue_Four' },
          { osuId: 2005, username: 'Blue_Five' },
        ],
      },
    ],
  };
  const publicPlayers = [
    { osuId: 1002, editionSlug: 's11', role: 'player', team: { id: id(4) }, tier: 3 },
    { osuId: 1003, editionSlug: 's11', role: 'player', team: { id: id(5) }, tier: 1 },
    { osuId: 1004, editionSlug: 's10', role: 'player', team: { id: id(4) }, tier: 4 },
    { osuId: 1005, editionSlug: 's11', role: 'player', team: { id: id(4) }, tier: 1.5 },
    { osuId: 2001, editionSlug: 's11', role: 'player', team: { id: id(5) }, tier: 2 },
  ];
  let playersAvailable = true;
  const { s } = source(async url => {
    const parsed = new URL(url);
    if (parsed.pathname === '/api/v1/tournaments/s11/teams') return response(publicTeams);
    if (parsed.pathname === '/api/v1/tournaments/s11/players') {
      if (!playersAvailable) return response({ error: { code: 'UNAVAILABLE' } }, 503);
      assert.equal(parsed.searchParams.get('page'), '1');
      assert.equal(parsed.searchParams.get('pageSize'), '100');
      return response({ data: publicPlayers, meta: { apiVersion: '1', pagination: {
        page: 1, pageSize: 100, total: publicPlayers.length, totalPages: 1,
        nextPage: null, collectionVersion: 'a'.repeat(64),
      } } });
    }
    return response(parsed.search ? empty() : fixture());
  });
  await s.connect({ edition: 's11', token });
  const store = new SessionStore();
  await store.command(await s.importTaskCommand({ id: 'import-with-rosters', version: store.state.version, fixtureId: id(1) }));
  const { a, b } = store.snapshot().session.match.teams;
  assert.deepEqual(a.roster, []);
  assert.deepEqual(b.roster, []);
  assert.equal(a.registeredRoster.length, 6);
  assert.equal(b.registeredRoster.length, 5);
  assert.deepEqual(a.registeredRoster[0], { name: 'Red_Captain', osuId: 1001, tier: 0 });
  assert.deepEqual(a.registeredRoster[1], { name: 'Red_Two', osuId: 1002, tier: 3 });
  assert(a.registeredRoster.slice(2).every(player => !Object.hasOwn(player, 'tier')));
  assert.equal(b.registeredRoster[0].tier, 2);
  assert.equal(b.registeredRoster[1].tier, 0);
  assert.deepEqual(a.registeredRoster[5], { name: 'Red_Six', osuId: 1006 });
  assert.deepEqual(b.registeredRoster[4], { name: 'Blue_Five', osuId: 2005 });

  const lineup = a.registeredRoster.slice(2);
  await store.command({ id: 'confirm-lineup', version: store.state.version, type: 'setting',
    payload: { field: 'roster', team: 'a', value: lineup } });
  const restored = new SessionStore({ state: JSON.parse(JSON.stringify(store.state)) });
  assert.deepEqual(restored.state.match.teams.a.roster, lineup);
  assert.equal(Object.hasOwn(restored.state.match.teams.a, 'registeredRoster'), false);
  assert.equal(restored.state.match.provenance, 'manual');
  assert.deepEqual(restored.state.match.teams.b.registeredRoster, b.registeredRoster);
  playersAvailable = false;
  const fallback = await s.importTaskCommand({ id: 'import-without-player-directory', version: store.state.version, fixtureId: id(1) });
  assert.equal(fallback.payload.teams.a.registeredRoster[0].tier, 0);
  assert.equal(fallback.payload.teams.a.registeredRoster[1].tier, undefined);

  restored.close();
  s.disconnect();
  store.close();
});

test('only explicit selection prepares a candidate offline, polling and import reuse it without OBS', async t => {
  const { installPool } = await import('./stable-fixture.js');
  const { calculationFixture } = await import('./calculation-fixture.js');
  const store = new SessionStore();
  const dir = await mkdtemp(join(tmpdir(), 'selected '));
  const folders = await installPool(dir, [101, 102, 103].map(id => ({ id, body: calculationFixture(id) })));
  const task = exhibitionFixture({ type: 'fixed_maps', count: 3, allowDraw: true });
  const config = { port: 0, backend: 'https://oclr.org' };
  const server = createOverlayServer(config, async url => response(new URL(url).search ? empty() : task), undefined, store);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  config.port = server.address().port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + config.port;
  const post = async body => {
    const response = await fetch(base + '/api/streaming', { method: 'POST', headers: {
      Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 200);
  };
  const service = server.beatmaps;
  service.setFolders('ws://127.0.0.1:24050/websocket/v2', folders);
  const gate = Promise.withResolvers();
  const resolve = service.resolve;
  let calls = 0;
  service.resolve = async (...args) => { calls++; await gate.promise; return resolve(...args); };
  await post({ action: 'connect', edition: 's11', token });
  await service.idle;
  assert.equal(calls, 0);
  await post({ action: 'select', fixtureId: id(1) });
  assert.equal(store.state.version, 0);
  assert.equal(store.state.pool.length, 0);
  gate.resolve();
  await service.idle;
  assert.equal(calls, 3);
  assert.equal((await fetch(base + '/api/beatmaps/101/metadata/NM')).status, 404);
  await post({ action: 'select', fixtureId: id(1) });
  await post({ action: 'import', fixtureId: id(1), id: 'use', version: 0 });
  await service.idle;
  assert.equal(store.state.pool.length, 3);
  assert.equal((await fetch(base + '/api/beatmaps/101/metadata/NM')).status, 200);
  assert.strictEqual(service.get(101, 'NM'), await resolve(101, 'NM', {
    checksum: service.get(101, 'NM').fileMd5, read: () => assert.fail('already cached'),
  }));
});

test('polling refreshes only the explicitly selected candidate and disconnect releases it', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const task = exhibitionFixture({ type: 'fixed_maps', count: 3, allowDraw: true });
  const { PoolPreparation } = await import('../server/pool-preparation.js');
  const service = new PoolPreparation();
  const scheduled = t.mock.method(service, 'schedule');
  const s = new StreamingSource({ backend: 'https://oclr.org', readJson: readBoundedJson,
    prepare: entries => service.select(entries),
    fetchImpl: async url => response(new URL(url).search ? empty() : task) });
  await s.connect({ edition: 's11', token });
  assert.equal(scheduled.mock.callCount(), 0);
  s.select(id(1));
  s.select(id(1));
  for (const next of [101, 104]) {
    task.data.mappools[0].entries[0].beatmapId = next;
    t.mock.timers.tick(15000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(scheduled.mock.callCount(), next === 101 ? 1 : 2);
    assert.equal(service.candidate[0].beatmapId, next);
  }
  s.disconnect();
  assert.equal(service.candidate.length, 0);
});
