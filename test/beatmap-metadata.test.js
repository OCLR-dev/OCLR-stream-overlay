import test from 'node:test';
import assert from 'node:assert/strict';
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


test('legacy official downloads without embedded IDs retain URL identity and calculate stars; conflicting IDs reject', async () => {
  const legacy = 'osu file format v9\n[General]\nMode:0\n[Metadata]\nTitle:Legacy\nArtist:Test\nCreator:Test\nVersion:Insane\n[Difficulty]\nCircleSize:5\nHPDrainRate:7\nApproachRate:8\nOverallDifficulty:8\nSliderMultiplier:1.2\nSliderTickRate:1\n[TimingPoints]\n0,500,4,0,0,100,1,0\n[HitObjects]\n64,64,1000,1,0,0:0:0:0:\n448,320,1500,1,0,0:0:0:0:';
  assert.equal(parseBeatmapMetadata(legacy, 81958), null);
  const resolve = createBeatmapMetadataResolver(async url => {
    assert.equal(url, 'https://osu.ppy.sh/osu/81958'); return new Response(legacy);
  }, { gapMs: 0 });
  const metadata = await resolve(81958, 'NM');
  assert.equal(metadata.beatmapId, 81958); assert.equal(metadata.difficulty, 'Insane');
  assert.ok(Number.isFinite(metadata.calculation.stars));
  const conflicting = createBeatmapMetadataResolver(async () => new Response(legacy.replace('[Metadata]', '[Metadata]\nBeatmapID:102')), { gapMs: 0 });
  assert.equal(await conflicting(81958, 'NM'), null);
});

test('local tosu /files/beatmap/file resolves offline without hitting osu.ppy.sh and overrides prior remote failure cache', async () => {
  const body = file('[Difficulty]\nCircleSize:4.5\nHPDrainRate:6\nApproachRate:9.5\nOverallDifficulty:8.5\n[TimingPoints]\n0,300,4,0,0,100,1,0');
  const md5 = createHash('md5').update(body).digest('hex');
  const calls = [];
  const resolve = createBeatmapMetadataResolver(async url => {
    calls.push(url);
    if (url.startsWith('http://127.0.0.1:24050/')) return new Response(body);
    throw new Error('OFFLINE');
  }, { gapMs: 0 });

  // Prior offline remote failure leaves a negative cache entry.
  assert.equal(await resolve(101, null), null);
  assert.deepEqual(calls, ['https://osu.ppy.sh/osu/101']);

  // Once tosu selects the map locally, local /files/beatmap/file succeeds immediately without hitting osu.ppy.sh.
  const localFile = { url: 'http://127.0.0.1:24050/files/beatmap/file', checksum: md5, stillCurrent: () => true };
  const local = await resolve(101, null, localFile);
  assert.equal(local.beatmapId, 101);
  assert.equal(local.stats.ar, 9.5);
  assert.deepEqual(calls, ['https://osu.ppy.sh/osu/101', 'http://127.0.0.1:24050/files/beatmap/file']);

  // Subsequent reads for the same local checksum hit the 24h local cache without refetching.
  assert.equal((await resolve(101, null, localFile)).stats.ar, 9.5);
  assert.equal(calls.length, 2);
});

test('local tosu file rejects map changes during download, mismatched IDs/checksums and unverified legacy files, falling back to osu.ppy.sh', async () => {
  const valid = file('[Difficulty]\nCircleSize:4\nHPDrainRate:5\nApproachRate:9\nOverallDifficulty:8');
  const legacy = 'osu file format v9\n[Metadata]\nTitle:LegacyLocal\nVersion:Hard\n[Difficulty]\nCircleSize:4\nHPDrainRate:5\nApproachRate:8\nOverallDifficulty:7\n';
  const legacyMd5 = createHash('md5').update(legacy).digest('hex');

  // Legacy file without BeatmapID succeeds locally when MD5 checksum matches.
  const legacyResolver = createBeatmapMetadataResolver(async url => {
    assert.equal(url, 'http://127.0.0.1:24050/files/beatmap/file');
    return new Response(legacy);
  }, { gapMs: 0 });
  assert.equal((await legacyResolver(777, null, { url: 'http://127.0.0.1:24050/files/beatmap/file', checksum: legacyMd5, stillCurrent: () => true })).title, 'LegacyLocal');

  // Mismatched BeatmapID, checksum mismatch, mid-download map switch, and legacy without checksum all reject local and fall back.
  for (const scenario of [
    { localBody: valid.replace('BeatmapID:101', 'BeatmapID:999'), checksum: null, current: true },
    { localBody: valid, checksum: '0'.repeat(32), current: true },
    { localBody: valid, checksum: null, current: false },
    { localBody: legacy, checksum: null, current: true },
  ]) {
    const calls = [];
    const resolve = createBeatmapMetadataResolver(async url => {
      calls.push(url);
      return new Response(url.includes('/files/beatmap/file') ? scenario.localBody : valid);
    }, { gapMs: 0 });
    const result = await resolve(101, null, { url: 'http://127.0.0.1:24050/files/beatmap/file', checksum: scenario.checksum, stillCurrent: () => scenario.current });
    assert.equal(result.beatmapId, 101);
    assert.deepEqual(calls, ['http://127.0.0.1:24050/files/beatmap/file', 'https://osu.ppy.sh/osu/101']);
  }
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

test('preloaded official cache never blocks reading a different local tosu checksum, and checksum changes re-verify', async () => {
  const officialBody = file('[Difficulty]\nCircleSize:4\nHPDrainRate:5\nApproachRate:7\nOverallDifficulty:8');
  const localBodyA = file('[Difficulty]\nCircleSize:4\nHPDrainRate:5\nApproachRate:9\nOverallDifficulty:8');
  const localBodyB = file('[Difficulty]\nCircleSize:4\nHPDrainRate:5\nApproachRate:9.8\nOverallDifficulty:8');
  const md5A = createHash('md5').update(localBodyA).digest('hex');
  const md5B = createHash('md5').update(localBodyB).digest('hex');
  let activeLocal = localBodyA;
  const calls = [];
  const resolve = createBeatmapMetadataResolver(async url => {
    calls.push(url);
    return new Response(url.includes('/files/beatmap/file') ? activeLocal : officialBody);
  }, { gapMs: 0 });

  // Pool preload fetches and caches official AR 7.
  assert.equal((await resolve(101, null)).stats.ar, 7);

  // Room selects local version A (AR 9) with a different checksum: must read local file instead of returning AR 7.
  assert.equal((await resolve(101, null, { url: 'http://127.0.0.1:24050/files/beatmap/file', checksum: md5A, stillCurrent: () => true })).stats.ar, 9);
  // Second read with same local checksum hits local cache.
  assert.equal((await resolve(101, null, { url: 'http://127.0.0.1:24050/files/beatmap/file', checksum: md5A, stillCurrent: () => true })).stats.ar, 9);
  assert.equal(calls.filter(u => u.includes('/files/beatmap/file')).length, 1);

  // Local file checksum changes to version B (AR 9.8): must re-read local file.
  activeLocal = localBodyB;
  assert.equal((await resolve(101, null, { url: 'http://127.0.0.1:24050/files/beatmap/file', checksum: md5B, stillCurrent: () => true })).stats.ar, 9.8);
  assert.equal(calls.filter(u => u.includes('/files/beatmap/file')).length, 2);
});

test('a slower remote request finishing or failing later never overwrites or evicts a newer local tosu result', async () => {
  const officialBody = file('[Difficulty]\nCircleSize:4\nHPDrainRate:5\nApproachRate:7\nOverallDifficulty:8');
  const localBody = file('[Difficulty]\nCircleSize:5\nHPDrainRate:6\nApproachRate:9\nOverallDifficulty:8');
  const localMd5 = createHash('md5').update(localBody).digest('hex');

  for (const remoteOutcome of ['succeed', 'fail']) {
    let releaseRemote;
    const remoteStarted = new Promise(resolve => { releaseRemote = resolve; });
    let finishRemote;
    const remoteGate = new Promise(resolve => { finishRemote = resolve; });
    const resolve = createBeatmapMetadataResolver(async url => {
      if (url.includes('/files/beatmap/file')) return new Response(localBody);
      releaseRemote();
      await remoteGate;
      if (remoteOutcome === 'fail') throw new Error('OFFLINE');
      return new Response(officialBody);
    }, { gapMs: 0 });

    const inFlightRemote = resolve(101, null);
    await remoteStarted;

    // Local tosu completes first with CS 5 / AR 9.
    const localFile = { url: 'http://127.0.0.1:24050/files/beatmap/file', checksum: localMd5, stillCurrent: () => true };
    const localResult = await resolve(101, null, localFile);
    assert.equal(localResult.stats.cs, 5);
    assert.equal(localResult.stats.ar, 9);

    // Earlier remote request finishes/fails afterwards.
    finishRemote();
    const remoteResult = await inFlightRemote;
    assert.equal(remoteOutcome === 'fail' ? remoteResult : remoteResult.stats.cs, remoteOutcome === 'fail' ? null : 4);

    // Subsequent request for the still-selected local map must still return CS 5 / AR 9.
    const after = await resolve(101, null, localFile);
    assert.equal(after.stats.cs, 5);
    assert.equal(after.stats.ar, 9);
  }
});
