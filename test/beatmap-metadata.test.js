import test from 'node:test';
import assert from 'node:assert/strict';
import { checksum } from './stable-fixture.js';
import { calculationFixture } from './calculation-fixture.js';
import { createHash } from 'node:crypto';
import { parseBeatmapMetadata, createBeatmapMetadataResolver } from '../server/beatmap-metadata.js';
import { createArtworkHandler } from '../server/artwork.js';
import { SessionStore } from '../server/session/store.js';

const file = sections => `osu file format v14\n[Metadata]\nBeatmapID:101\nBeatmapSetID:42\n${sections}`;

test('official files provide original CS/HP/AR/OD and BPM range without applying guessed mods', () => {
  const result = parseBeatmapMetadata(file('[Difficulty]\nCircleSize:0\nHPDrainRate:4.5\nApproachRate:9.8\nOverallDifficulty:8.4\n[TimingPoints]\n0,500,4,0,0,100,1,0\n1000,-50,4,0,0,100,0,0\n2000, 250, 4, 0, 0, 100, 1, 0'), 101);
  assert.deepEqual(result, { beatmapId: 101, setId: 42, source: 'osu-file',
    title: '', titleUnicode: '', artist: '', artistUnicode: '', difficulty: '', mapper: '', length: null, objects: 0,
    stats: { cs: 0, hp: 4.5, ar: 9.8, od: 8.4, bpm: { min: 120, max: 240 } } });
});

test('missing, empty and invalid original attributes stay unknown; inherited timing points do not supply BPM', () => {
  const result = parseBeatmapMetadata(file('[Difficulty]\nCircleSize:\nHPDrainRate:NaN\nApproachRate:-1\nOverallDifficulty:Infinity\n[TimingPoints]\n0,-50,4,0,0,100,0,0\n1,500,4,0,0,100,0,0'), 101);
  assert.deepEqual(result.stats, { cs: null, hp: null, ar: null, od: null, bpm: { min: null, max: null } });
  assert.equal(parseBeatmapMetadata(file('[Difficulty]'), 102), null);
  assert.equal(parseBeatmapMetadata('<html>not an osu file</html>', 101), null);
});


test('artwork metadata route serves local tosu /files/beatmap/file when live map matches and stays offline-capable', async t => {
  const body = file('[Metadata]\nTitle:Offline Map\nBeatmapID:101\nBeatmapSetID:42\n[Difficulty]\nCircleSize:4\nHPDrainRate:6\nApproachRate:9.2\nOverallDifficulty:8');
  const store = new SessionStore();
  t.after(() => store.close());
  store.state.pool = [{ id: 'nm1', beatmapId: 101, setId: 42, mod: 'NM', label: 'NM1' }];
  store.live.tosu = { status: 'live', data: { beatmap: { id: 101, setId: 42, checksum: createHash('md5').update(body).digest('hex') } } };
  const calls = [];
  const handler = createArtworkHandler({ session: store, wsUrl: 'ws://127.0.0.1:24050/websocket/v2' }, async url => {
    calls.push(url);
    if (url === 'http://127.0.0.1:24050/files/beatmap/file') return new Response(body);
    throw new Error('MUST_NOT_HIT_OSU_PPY_SH');
  }, store);
  let status; let payload = '';
  await handler({ method: 'GET' }, { writeHead(code) { status = code; }, end(chunk = '') { payload += chunk; } },
    new URL('http://localhost/api/beatmaps/101/metadata'));
  assert.equal(status, 200);
  assert.equal(JSON.parse(payload).stats.ar, 9.2);
  assert.deepEqual(calls, ['http://127.0.0.1:24050/files/beatmap/file']);
});

test('missing, conflicting and unverified files stay unavailable, verified legacy files may omit BID', async () => {
  const resolve = createBeatmapMetadataResolver();
  const body = file('[Difficulty]\nCircleSize:4');
  const legacy = body.replace('BeatmapID:101', '');
  const zeroBid = body.replace('BeatmapID:101', 'BeatmapID:0');
  const negBid = body.replace('BeatmapID:101', 'BeatmapID:-1');
  assert.equal(parseBeatmapMetadata(legacy, 101), null);
  assert.equal(parseBeatmapMetadata(zeroBid, 101), null);
  assert.equal(parseBeatmapMetadata(negBid, 101), null);
  assert.equal(await resolve(101, 'NM', null), null);
  assert.equal(await resolve(101, null, { checksum: '0'.repeat(32), read: () => body }), null);
  assert.equal(await resolve(102, null, { checksum: checksum(body), read: () => body }), null);
  assert.equal((await resolve(101, null, { checksum: checksum(legacy), read: () => legacy })).stats.cs, 4);
  assert.equal((await resolve(101, null, { checksum: checksum(zeroBid), read: () => zeroBid })).stats.cs, 4);
  assert.equal((await resolve(101, null, { checksum: checksum(negBid), read: () => negBid })).stats.cs, 4);
});

test('content cache coalesces reads by BID, digest and mod and retries partial SR after one minute', async () => {
  let calls = 0, now = 0;
  const resolve = createBeatmapMetadataResolver({ now: () => now, calculate: async (_, mod) =>
    ({ mod, stars: ++calls === 1 ? null : 6, clockRate: mod === 'DT' ? 1.5 : 1 }) });
  const body = calculationFixture();
  const input = body => ({ checksum: checksum(body), read: () => body });
  const [a, b] = await Promise.all([resolve(101, 'HD', input(body)), resolve(101, 'HD', input(body))]);
  assert.equal(a, b);
  assert.equal(a.calculation.stars, null);
  assert.equal(await resolve(101, 'HD', input(body)), a);
  now = 60001;
  assert.equal((await resolve(101, 'HD', input(body))).calculation.stars, 6);
  assert.equal((await resolve(101, 'DT', input(body))).calculation.bpm.min, 180);
  const changed = await resolve(101, 'HD', input(body.replace('CircleSize:4', 'CircleSize:5')));
  assert.equal(changed.stats.cs, 5);
  assert.equal(calls, 4);
});
