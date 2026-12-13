import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ShowcaseStore } from '../server/showcase.js';
import { ShowcaseReplayList } from '../server/showcase-replay-list.js';
import { checkInstallation, readLocalMap, replayPath } from '../server/showcase-local.js';
import { normalizeShowcaseTokens, ordinaryClient } from '../server/obs/showcase-replay.js';
import { SessionStore } from '../server/session/store.js';
import { createOverlayServer } from '../server/app.js';
import { replayFixture } from './showcase-replay-fixture.js';
import { calculationFixture } from './calculation-fixture.js';
import { checksum, installPool } from './stable-fixture.js';

const bytes = Buffer.from(calculationFixture(-1).replace('BeatmapSetID:42', 'Version:Local test'));
const md5 = checksum(bytes);
const replay = () => replayFixture(md5.toUpperCase());
const auth = { showcaseConnection: () => ({ connection: 'test' }) };

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'showcase-local-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('unsubmitted maps use exact file bytes and verify the installed version against the Stable index', async t => {
  const dir = await directory(t);
  const folders = await installPool(dir, [{ id: -1, body: bytes }]);
  const map = readLocalMap('TB', bytes);
  assert.equal(map.checksum, md5);
  assert.equal(map.beatmapId, null);
  assert.throws(() => readLocalMap('TB', Buffer.from(bytes.toString().replace('BeatmapID:-1', 'BeatmapID:123'))), /BID/);
  for (const field of ['BeatmapID:0', '']) {
    assert.ok(readLocalMap('TB', Buffer.from(bytes.toString().replace('BeatmapID:-1', field))).checksum);
  }
  const check = async () => (await checkInstallation([map], folders, null)).get('TB');
  assert.equal(await check(), '');
  await writeFile(join(folders.songs, '测试 -1', '中文 [Hard].osu'), 'changed');
  assert.match(await check(), /修改/);
});

test('mixed queue preserves local files across restart and uses checksum for launch, live stats, completion and removal', async t => {
  const dir = await directory(t);
  const session = new SessionStore({ file: join(dir, 'session.json') });
  const before = structuredClone(session.state);
  t.after(() => session.close());
  let completed;
  const obs = {
    replayLaunchGate: () => 'ready', holdShowcaseReplay() {},
    coverSnapshot: () => ({ completed }),
    async launchShowcaseReplay({ map, slotId, validate, launch, notify }) {
      validate();
      await launch();
      completed = { map, slotId, serial: (completed?.serial || 0) + 1 };
      notify('completed');
    },
  };
  let store, list;
  async function open() {
    store = new ShowcaseStore(session, { obs: () => obs });
    await store.ready;
    list = new ShowcaseReplayList(store, auth, async path => async () => assert.deepEqual(await readFile(path), replay()));
    store.onChange = () => list.sync();
  }
  await open();
  const token = () => store.currentPoolToken();
  await store.command({ type: 'pool-text', poolToken: token(), text: 'NM1 101\nHD1 202' });
  const action = (action, fields, data, map) => list.command({ action, poolToken: token(), ...fields }, data, map);
  const attach = slotId => action('attach', { slotId, filename: 'a.osr' }, replay());
  await attach('NM1');
  const add = (label, data) => action('add-map', { label, position: 1, filename: 'local.osr' }, data, bytes);
  await assert.rejects(add('TB', replayFixture()), /MD5/);
  await assert.rejects(add('NM1', replay()), /重复/);
  const result = await add('TB', replay());
  assert.deepEqual(result.rows.map(row => row.slotId), ['NM1', 'TB', 'HD1']);
  await assert.rejects(add('FM1', replay()), /已在播放列表/);
  await assert.rejects(action('attach', { slotId: 'TB', filename: 'bad.osr' }, replayFixture()), /MD5/);
  list.close();
  await open();
  t.after(() => list.close());
  assert.deepEqual(list.snapshot().rows, result.rows.map(({ localIssue, ...row }) => ({ ...row, localIssue: undefined })));
  assert.equal(store.snapshot().poolText, 'NM1 101\nHD1 202');
  assert.doesNotMatch(JSON.stringify(store.snapshot()), /local\.osr|Test player/);
  for (const id of [0, -1, null]) {
    const data = { beatmap: { id, checksum: md5.toUpperCase(), stats: { stars: { total: 5.55 } } } };
    session.live.tosu = { data, status: 'live', updatedAt: new Date().toISOString() };
    const frame = normalizeShowcaseTokens({ osuIsRunning: 1, status: 8, mapid: id, md5 });
    assert.ok(ordinaryClient(data, frame.map));
    assert.equal(store.snapshot().matchedId, 'TB');
    assert.equal(store.snapshot().mapParameters.stats.stars.total, 5.55);
    assert.equal(store.snapshot().mapParameters.checksum, md5);
    data.beatmap.checksum = 'b'.repeat(32);
    assert.equal(store.snapshot().currentMap, null);
  }
  const play = index => action('play', { slotId: result.rows[index].slotId, replayId: result.rows[index].selectedId, generation: list.generation });
  assert.equal((await play(0)).nextSlot, 'TB');
  assert.deepEqual(store.snapshot().transition.shown, ['NM1']);
  assert.equal((await play(1)).nextSlot, 'HD1');
  assert.equal(completed.map, md5);
  assert.deepEqual(store.snapshot().transition.shown, ['NM1', 'TB']);
  await rm(replayPath(store.file, result.rows[1].selectedId));
  assert.match((await action('check-local')).rows[1].localIssue, /回放缺失/);
  await action('remove-map', { slotId: 'TB' });
  assert.deepEqual(store.snapshot().pool.map(entry => entry.id), ['NM1', 'HD1']);
  assert.deepEqual(session.state, before);
});

test('local import accepts same-origin multipart and restricts artwork to the selected local checksum', async t => {
  const session = new SessionStore();
  const config = { port: 0, wsUrl: 'ws://127.0.0.1:24050/websocket/v2' };
  const calls = [];
  const server = createOverlayServer(config, async url => {
    calls.push(url);
    return new Response(Buffer.from('image'), { headers: { 'Content-Type': 'image/jpeg' } });
  }, undefined, session);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { session.close(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  config.port = server.address().port;
  const form = new FormData();
  form.set('poolToken', (await fetch(base + '/api/showcase').then(r => r.json())).poolToken);
  form.set('position', '0');
  form.set('label', 'TB');
  form.set('map', new File([bytes], 'map.osu'));
  form.set('replay', new File([replay()], 'match.osr'));
  const post = origin => fetch(base + '/api/showcase/replays/map', { method: 'POST', headers: { Origin: origin }, body: form });
  assert.equal((await post('https://example.org')).status, 403);
  assert.equal((await post(base)).status, 200);
  assert.equal((await post(base)).status, 409);
  const art = () => fetch(base + '/api/beatmaps/local-' + md5 + '/local-background');
  assert.equal((await art()).status, 404);
  session.live.tosu = { status: 'live', updatedAt: new Date().toISOString(), data: { beatmap: { id: -1, checksum: md5 } } };
  assert.equal((await art()).status, 200);
  session.live.tosu.data.beatmap.checksum = 'b'.repeat(32);
  assert.equal((await art()).status, 404);
  assert.deepEqual(calls, ['http://127.0.0.1:24050/files/beatmap/background']);
});

test('inserting a local slot preserves selected website replays and cache across refresh', async t => {
  const dir = await directory(t);
  const store = new ShowcaseStore(null, { file: join(dir, 'showcase.json') });
  await store.ready;
  await store.command({ type: 'pool-text', text: 'NM1 101', poolToken: store.currentPoolToken() });
  store.state.website = { edition: 's11', pool: { id: 'pool', version: 7 }, covers: [], entriesById: [{ slot: 'NM1', entryId: 'entry' }] };
  const remote = new Map([['entry', { slot: 'NM1', replays: [{ id: 'first' }, { id: 'second' }] }]]);
  const list = new ShowcaseReplayList(store, { ...auth, async readShowcase(input) {
    return { data: input.replays ? remote : replay(), isCurrent: () => true };
  } });
  t.after(() => list.close());
  const run = (action, fields) => list.command({ action, poolToken: store.currentPoolToken(), ...fields }, replay(), bytes);
  await run('refresh');
  await run('select', { slotId: 'NM1', replayId: 'second' });
  await list.cacheSelected(store.state.website);
  const before = list.snapshot().rows[0];
  assert.equal(before.cached, true);
  const result = await run('add-map', { label: 'TB', filename: 'local.osr', position: 0 });
  assert.deepEqual(result.rows[1], before);
  assert.deepEqual((await run('refresh')).rows[1], before);
  assert.equal(store.snapshot().websitePool.version, 7);
});
