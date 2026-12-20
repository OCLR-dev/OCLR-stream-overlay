import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../server/session/store.js';
import { PoolPreparation } from '../server/pool-preparation.js';
import { indexStableDatabase } from '../server/stable-database.js';
import { stableFile, stableFolders } from '../server/stable-files.js';
import { createBeatmapMetadataResolver } from '../server/beatmap-metadata.js';
import { database, installPool, checksum } from './stable-fixture.js';
import { calculationFixture } from './calculation-fixture.js';

const url = 'ws://127.0.0.1:24050/websocket/v2';
const entry = (id, mod = 'NM') => ({ id: mod + id, label: mod + id, mod, beatmapId: id });
const map = id => ({ id, body: calculationFixture(id) });
const attributes = mod => ({ stars: 6, clockRate: 1, mod });

async function setup(t, maps, calculate) {
  const dir = await mkdtemp(join(tmpdir(), '本机 图池 '));
  const folders = await installPool(dir, maps);
  const store = new SessionStore();
  const service = new PoolPreparation({ resolve: createBeatmapMetadataResolver({ calculate }) });
  t.after(async () => {
    service.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { store, service, folders, dir };
}

test('Stable skips both star formats, rejects truncation, ambiguous BIDs, nonlocal paths and traversal', () => {
  const row = { id: 101, folder: '比赛 图池', filename: 'test.osu', checksum: 'a'.repeat(32) };
  const other = { ...row, checksum: 'b'.repeat(32) };
  for (const version of [20210820, 20250107, 20260101]) {
    const bytes = database([row, other], version);
    const entries = indexStableDatabase(bytes).get(101);
    assert.equal(entries.length, 2);
    assert.equal(stableFile(tmpdir(), entries), null);
    assert.equal(stableFile(tmpdir(), entries, other.checksum).checksum, other.checksum);
    assert.throws(() => indexStableDatabase(bytes.subarray(0, -5)));
  }
  for (const filename of ['../x.osu', '..\\x.osu', 'C:evil.osu', 'test.exe']) {
    assert.equal(stableFile(tmpdir(), [{ ...row, filename }]), null);
  }
  assert.equal(stableFolders('ws://example.org', { game: tmpdir(), songs: tmpdir() }), null);
  assert.equal(stableFolders(url, { game: tmpdir(), songs: '//server/share' }), null);
});

test('restore waits for local folders, skips corrupt and missing maps and picks up refreshed DB', async t => {
  let calls = 0;
  const { store, service, folders, dir } = await setup(t, [map(1), map(2)], async (_, mod) => {
    calls++;
    return attributes(mod);
  });
  await writeFile(join(folders.songs, '测试 1', '中文 [Hard].osu'), 'corrupt');
  store.state.pool = [entry(1), entry(3), entry(2, 'FM'), entry(2, 'TB'), entry(2, 'HD')];
  service.attach(store);
  await service.idle;
  assert.equal(calls, 0);
  service.setFolders(url, folders);
  await service.idle;
  assert.equal(store.live.beatmaps.ready, 3);
  assert.equal(calls, 2);
  assert.equal(service.get(1, 'NM'), null);
  assert.equal(service.get(3, 'NM'), null);
  await installPool(dir, [map(2), map(3)]);
  service.schedule();
  await service.idle;
  assert.equal(store.live.beatmaps.ready, 4);
  assert.equal(calls, 3);
  assert.ok(!JSON.stringify(store.snapshot()).includes('自定义 Songs'));
});

test('candidate switches discard queued maps, prioritize live then current and reuse imported results', async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const calls = [];
  const { store, service, folders } = await setup(t, [1, 2, 3, 4, 5].map(map), async (body, mod) => {
    calls.push(Number(body.match(/BeatmapID:(\d+)/)[1]));
    if (calls.length === 1) { started.resolve(); await release.promise; }
    return attributes(mod);
  });
  service.attach(store);
  service.setFolders(url, folders);
  service.select([entry(1), entry(2)]);
  await started.promise;
  store.state.pool = [entry(3), entry(4)];
  store.live.tosu = { status: 'live', data: { beatmap: { id: 4 } } };
  store.emit();
  service.select([entry(5), entry(1)]);
  release.resolve();
  await service.idle;
  assert.deepEqual(calls, [1, 4, 3, 5]);
  store.state.pool = [entry(5), entry(1)];
  store.emit();
  service.select([entry(5), entry(1)]);
  await service.idle;
  assert.equal(store.live.beatmaps.ready, 2);
  assert.equal(calls.length, 4);
});

test('Playing and Ranking retain the prepared file across DB changes and reconnect until Ready', async t => {
  const { store, service, folders, dir } = await setup(t, [map(1)], async (_, mod) => attributes(mod));
  store.state.pool = [entry(1, 'HD')];
  service.attach(store);
  service.setFolders(url, folders);
  await service.idle;
  const before = service.get(1, 'HD');
  const changed = calculationFixture(1).replace('CircleSize:4', 'CircleSize:5');
  await installPool(dir, [{ id: 1, body: changed }, map(2)]);
  for (const ipcState of [3, null, 4, 1]) {
    store.live.tosu = ipcState === null ? { status: 'stale', data: null } : { status: 'live', data: {
      beatmap: { id: 1, checksum: checksum(changed) }, tourney: { ipcState, players: [], teams: {}, totalScore: {} },
    } };
    store.emit();
    await service.idle;
    if (ipcState !== 1) assert.equal(service.get(1, 'HD'), before);
  }
  assert.equal(service.get(1, 'HD').stats.cs, 5);
});

test('saving local custom CA triggers NM preparation without opening an output', async t => {
  const { newCustomSession } = await import('../server/session/model.js');
  const { store, service, folders } = await setup(t, [map(1)], async (_, mod) => attributes(mod));
  store.state = newCustomSession();
  service.attach(store);
  service.setFolders(url, folders);
  await store.command({ id: 'save-ca', version: 0, type: 'setting', payload: { field: 'pool', value: [entry(1, 'CA')] } });
  await service.idle;
  assert.equal(service.get(1, 'NM').calculation.mod, 'NM');
  assert.equal(store.live.beatmaps.ready, 1);
});

test('live-20261220 #2: stale deleted DB duplicate resolves to the surviving file, and live tosu fallback survives map switches', async t => {
  const body1 = calculationFixture(1);
  const body2 = calculationFixture(2);
  const dir = await mkdtemp(join(tmpdir(), 'pool-dup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const folders = await installPool(dir, [{ id: 1, body: body1 }]);
  // Add a stale osu!.db entry pointing to a deleted older file for BID 1
  const dbPath = join(folders.game, 'osu!.db');
  const staleDb = database([
    { id: 1, folder: 'deleted-old-copy', filename: 'old.osu', checksum: 'f'.repeat(32) },
    { id: 1, folder: '测试 1', filename: '中文 [Hard].osu', checksum: checksum(body1) },
  ]);
  await writeFile(dbPath, staleDb);

  const store = new SessionStore();
  t.after(() => store.close());
  const service = new PoolPreparation({
    resolve: createBeatmapMetadataResolver({ calculate: async (_, mod) => attributes(mod) }),
    fetchImpl: async () => new Response(body2),
  });
  t.after(() => service.close());
  store.state.pool = [entry(1, 'DT'), entry(2, 'NM')];
  service.attach(store);
  service.setFolders(url, folders);
  await service.idle;

  // BID 1 resolves cleanly despite the deleted duplicate row in osu!.db
  assert.equal(service.get(1, 'DT')?.calculation?.stars, 6);
  // BID 2 is not yet in osu!.db -> live tosu selecting BID 2 fills metadata & setId and survives switching away
  store.live.tosu = { status: 'live', data: { beatmap: { id: 2, setId: 2258696, checksum: checksum(body2) }, tourney: { ipcState: 1 } } };
  store.emit();
  await service.idle;
  assert.equal(service.get(2, 'NM')?.calculation?.stars, 6);
  assert.equal(service.setIdFor(2), 2258696);

  // Switch to another map -> BID 2 metadata & setId remain retained
  store.live.tosu = { status: 'live', data: { beatmap: { id: 1, setId: 100, checksum: checksum(body1) }, tourney: { ipcState: 1 } } };
  store.emit();
  await service.idle;
  assert.equal(service.get(2, 'NM')?.calculation?.stars, 6);
  assert.equal(service.setIdFor(2), 2258696);
});
