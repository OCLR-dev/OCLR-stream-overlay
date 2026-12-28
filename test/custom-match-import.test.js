import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createOverlayServer } from '../server/app.js';
import { calculateBeatmap, testModForCategory } from '../server/beatmap-calculation.js';
import { parseShowcasePool } from '../server/showcase-pool.js';
import { SessionStore } from '../server/session/store.js';
import { newCustomSession, newSession } from '../server/session/model.js';
import { calculationFixture } from './calculation-fixture.js';

// Minimal valid 1x1 PNG (red pixel) and safe SVG fixtures.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);
const TINY_PNG_DATA_URI = `data:image/png;base64,${TINY_PNG.toString('base64')}`;
const SAFE_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#1d4ed8"/></svg>', 'utf8');
const SAFE_SVG_DATA_URI = `data:image/svg+xml;base64,${SAFE_SVG.toString('base64')}`;
const SAFE_SVG_UTF8_URI = `data:image/svg+xml;utf8,${encodeURIComponent(SAFE_SVG.toString('utf8'))}`;
const UNSAFE_SVG_DATA_URI = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')}`;

async function startTestServer(t, { custom = true, fetchImpl = fetch } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'custom-import-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.json');
  const store = new SessionStore({ file, state: custom ? newCustomSession() : newSession() });
  await store.save(store.state);
  const config = { port: 0, mode: custom ? 'custom' : 'manual', customMatch: custom, wsUrl: '', session: store };
  const server = createOverlayServer(config, fetchImpl, undefined, store);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  config.port = server.address().port;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return {
    dir,
    file,
    store,
    baseUrl: `http://127.0.0.1:${config.port}`,
  };
}

test('external HTTP JSON import supports Data URI + remote URL team flags, logo, flexible roster/pool and lossless round-trip export', async t => {
  const fetchedUrls = [];
  const mockFetch = async url => {
    fetchedUrls.push(String(url));
    if (String(url) === 'https://cdn.example.com/blue-redirect') {
      return new Response(null, { status: 302, headers: { Location: 'https://cdn.example.com/blue-flag.svg' } });
    }
    if (String(url) === 'https://cdn.example.com/blue-flag.svg') {
      return new Response(SAFE_SVG, { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
    }
    return new Response('not found', { status: 404 });
  };

  const { baseUrl, file, store } = await startTestServer(t, { custom: true, fetchImpl: mockFetch });

  // Local script POST without Origin header works with application/json.
  const payload = {
    format: 'custom-match-config-v1',
    title: 'External Open 2026',
    stageName: 'Semifinals',
    bestOf: 9,
    mode: '3v3',
    source: '16x9',
    banCount: 2,
    allowSameModBan: false,
    fmEzMultiplier: 1.5,
    accentColor: '#2563eb',
    showVictoryRecap: true,
    logo: TINY_PNG_DATA_URI,
    teams: {
      a: {
        id: 'team-alpha',
        name: 'Alpha Squad',
        flag: TINY_PNG_DATA_URI,
        roster: [
          { name: 'Alice', osuId: 1001, tier: 'C' },
          { name: 'Bob', osuId: '1002', tier: 'T2' },
          'Carol,1003,3',
        ],
      },
      b: {
        id: 'team-beta',
        name: 'Beta Force',
        flag: 'https://cdn.example.com/blue-redirect',
        roster: 'Dave,2001,Captain\nEve,2002',
      },
    },
    pool: [
      { label: 'NM1', beatmapId: '501001', title: 'Alpha Map' },
      { label: 'HD1', beatmapId: 501002, title: 'Hidden Map' },
      { label: 'TB1', beatmapId: 501999, title: 'Decider' },
    ],
    bpPreset: 'single-ban-alternate',
    ldcS2: { enabled: true },
  };

  const importRes = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(importRes.status, 200);
  const imported = await importRes.json();
  assert.equal(imported.ok, true);
  assert.deepEqual(imported.importedAssets, { logo: 'updated', flagA: 'updated', flagB: 'updated' });
  assert.equal(imported.warnings.length, 0);
  assert.equal(imported.snapshot.session.match.ldcS2?.enabled, true);
  assert.deepEqual(fetchedUrls, [
    'https://cdn.example.com/blue-redirect',
    'https://cdn.example.com/blue-flag.svg',
  ]);

  const s = imported.snapshot.session;
  assert.equal(s.match.title, 'External Open 2026');
  assert.equal(s.match.stageName, 'Semifinals');
  assert.equal(s.match.bestOf, 9);
  assert.equal(s.match.mode, '3v3');
  assert.equal(s.match.provenance, 'custom-import');
  assert.equal(s.match.logoMode, 'image');
  assert.ok(s.match.logoUpdatedAt);
  assert.equal(s.match.teams.a.name, 'Alpha Squad');
  assert.ok(s.match.teams.a.flagUpdatedAt);
  assert.deepEqual(s.match.teams.a.roster, [
    { name: 'Alice', osuId: 1001, tier: 0 },
    { name: 'Bob', osuId: 1002, tier: 2 },
    { name: 'Carol', osuId: 1003, tier: 3 },
  ]);
  assert.equal(s.match.teams.b.name, 'Beta Force');
  assert.ok(s.match.teams.b.flagUpdatedAt);
  assert.deepEqual(s.match.teams.b.roster, [
    { name: 'Dave', osuId: 2001, tier: 0 },
    { name: 'Eve', osuId: 2002 },
  ]);
  assert.deepEqual(s.pool.map(e => [e.id, e.mod, e.label, e.beatmapId]), [
    ['NM1', 'NM', 'NM1', 501001],
    ['HD1', 'HD', 'HD1', 501002],
    ['TB1', 'TB', 'TB1', 501999],
  ]);

  // Verify served image assets and security headers.
  const flagARes = await fetch(`${baseUrl}/api/custom-flag/a?v=${s.match.teams.a.flagUpdatedAt}`);
  assert.equal(flagARes.status, 200);
  assert.equal(flagARes.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await flagARes.arrayBuffer()), TINY_PNG);

  const flagBRes = await fetch(`${baseUrl}/api/custom-flag/b?v=${s.match.teams.b.flagUpdatedAt}`);
  assert.equal(flagBRes.status, 200);
  assert.equal(flagBRes.headers.get('content-type'), 'image/svg+xml');
  assert.match(flagBRes.headers.get('content-security-policy') || '', /sandbox/);
  assert.deepEqual(Buffer.from(await flagBRes.arrayBuffer()), SAFE_SVG);

  // Verify persistence across SessionStore reload.
  const reopened = await SessionStore.open(file);
  t.after(() => reopened.close());
  assert.equal(reopened.state.match.teams.a.flagUpdatedAt, store.state.match.teams.a.flagUpdatedAt);
  assert.equal(reopened.state.match.teams.b.flagUpdatedAt, store.state.match.teams.b.flagUpdatedAt);

  // Verify export includes inline Data URIs and round-trips cleanly.
  const exportRes = await fetch(`${baseUrl}/api/custom-match/config?download=1`);
  assert.equal(exportRes.status, 200);
  assert.match(exportRes.headers.get('content-disposition') || '', /attachment/);
  const exported = await exportRes.json();
  assert.equal(exported.format, 'custom-match-config-v1');
  assert.equal(exported.logo, TINY_PNG_DATA_URI);
  assert.equal(exported.teams.a.flag, TINY_PNG_DATA_URI);
  assert.equal(exported.teams.b.flag, SAFE_SVG_DATA_URI);

  const exportLiteRes = await fetch(`${baseUrl}/api/custom-match/config?includeAssets=0`);
  const exportedLite = await exportLiteRes.json();
  assert.equal(exportedLite.logo, undefined);
  assert.equal(exportedLite.teams.a.flag, undefined);
  assert.equal(exportedLite.teams.b.flag, undefined);

  // Single undo reverts the entire atomic import.
  const undoRes = await fetch(`${baseUrl}/api/session/command`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ id: randomUUID(), version: store.state.version, type: 'undo' }),
  });
  assert.equal(undoRes.status, 200);
  const afterUndo = await undoRes.json();
  assert.equal(afterUndo.session.match.title, '自定义赛事 · 待配置');
  assert.equal(afterUndo.session.match.teams.a.flagUpdatedAt, undefined);
});

test('import enforces security guards, SSRF blocking, conflict dry-run, and archive+reset flow', async t => {
  const { baseUrl, dir, store } = await startTestServer(t, { custom: true });

  // Reject cross-origin and wrong content-type.
  const crossOrigin = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ format: 'custom-match-config-v1', title: 'Evil' }),
  });
  assert.equal(crossOrigin.status, 403);

  const badType = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: '{}',
  });
  assert.equal(badType.status, 415);

  // Reject unsafe SVG and loopback/private URLs without mutating session.
  for (const flag of [UNSAFE_SVG_DATA_URI, 'http://127.0.0.1:3011/api/health', 'http://localhost/flag.png', 'http://169.254.169.254/latest/meta-data/']) {
    const res = await fetch(`${baseUrl}/api/custom-match/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'custom-match-config-v1',
        title: 'Blocked Test',
        teams: { a: { name: 'Red', flag }, b: { name: 'Blue' } },
      }),
    });
    assert.equal(res.status, 400);
  }
  assert.equal(store.state.match.title, '自定义赛事 · 待配置');

  // Seed an active match with wsUrl, a pool map, a ban, and a flag.
  await store.command({
    id: randomUUID(),
    version: store.state.version,
    type: 'auto',
    payload: { bp: true, scenes: false, results: true, wsUrl: 'ws://127.0.0.1:24050/websocket/v2' },
  });
  const seedRes = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'custom-match-config-v1',
      title: 'Match 1',
      bestOf: 5,
      teams: { a: { name: 'Red 1', flag: TINY_PNG_DATA_URI }, b: { name: 'Blue 1' } },
      pool: 'NM1 601001 First Map\nTB1 601999 TB Map',
    }),
  });
  assert.equal(seedRes.status, 200);
  await store.command({
    id: randomUUID(),
    version: store.state.version,
    type: 'apply-pool-action',
    payload: { entryId: 'NM1', action: 'ban', team: 'a', slot: 0 },
  });

  // In-place import removing the banned map must be rejected on dry-run BEFORE overwriting flag files.
  const conflictRes = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'custom-match-config-v1',
      title: 'Match 2',
      teams: { a: { name: 'Red 2', flag: SAFE_SVG_DATA_URI }, b: { name: 'Blue 2' } },
      pool: [{ label: 'HD1', beatmapId: 602001 }],
    }),
  });
  assert.equal(conflictRes.status, 409);
  assert.equal(store.state.match.title, 'Match 1');
  const flagStillPng = await fetch(`${baseUrl}/api/custom-flag/a`);
  assert.equal(flagStillPng.headers.get('content-type'), 'image/png');

  // Importing with reset: true archives Match 1, preserves wsUrl/follow settings, and loads Match 2.
  const resetRes = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      reset: true,
      config: {
        format: 'custom-match-config-v1',
        title: 'Match 2',
        bestOf: 7,
        banCount: 0,
        teams: { a: { name: 'Red 2' }, b: { name: 'Blue 2', flag: SAFE_SVG_UTF8_URI } },
        pool: [{ label: 'HD1', beatmapId: 602001 }],
      },
    }),
  });
  assert.equal(resetRes.status, 200);
  const resetBody = await resetRes.json();
  assert.equal(resetBody.reset, true);
  assert.equal(resetBody.snapshot.session.match.title, 'Match 2');
  assert.equal(resetBody.snapshot.session.match.banCount, 0);
  assert.equal(resetBody.snapshot.session.match.teams.a.flagUpdatedAt, undefined);
  assert.ok(resetBody.snapshot.session.match.teams.b.flagUpdatedAt);
  assert.equal(resetBody.snapshot.session.auto.wsUrl, 'ws://127.0.0.1:24050/websocket/v2');
  assert.equal(resetBody.snapshot.session.auto.scenes, false);

  const archives = await readdir(join(dir, 'archive'));
  assert.ok(archives.length >= 1, 'expected previous match archived before reset import');
  const clearedFlagA = await fetch(`${baseUrl}/api/custom-flag/a`);
  assert.equal(clearedFlagA.status, 404);
});

test('team flag HTTP upload/delete endpoints work in custom match and are rejected in non-custom sessions', async t => {
  const customEnv = await startTestServer(t, { custom: true });

  const uploadA = await fetch(`${customEnv.baseUrl}/api/custom-flag/a`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/png' },
    body: TINY_PNG,
  });
  assert.equal(uploadA.status, 200);
  const body1 = await uploadA.json();
  assert.equal(body1.team, 'a');
  assert.equal(body1.mime, 'image/png');

  // Second immediate upload gets a strictly newer version stamp.
  const uploadA2 = await fetch(`${customEnv.baseUrl}/api/custom-flag/a`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/svg+xml' },
    body: SAFE_SVG,
  });
  assert.equal(uploadA2.status, 200);
  const body2 = await uploadA2.json();
  assert.notEqual(body2.updatedAt, body1.updatedAt);

  const delA = await fetch(`${customEnv.baseUrl}/api/custom-flag/a`, { method: 'DELETE' });
  assert.equal(delA.status, 200);
  assert.equal(customEnv.store.state.match.teams.a.flagUpdatedAt, undefined);
  assert.equal((await fetch(`${customEnv.baseUrl}/api/custom-flag/a`)).status, 404);

  // Non-custom session must reject both flag and import endpoints.
  const oclrEnv = await startTestServer(t, { custom: false });
  assert.equal((await fetch(`${oclrEnv.baseUrl}/api/custom-match/config`)).status, 403);
  assert.equal((await fetch(`${oclrEnv.baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'custom-match-config-v1' }),
  })).status, 403);
  assert.equal((await fetch(`${oclrEnv.baseUrl}/api/custom-flag/a`)).status, 403);
});

test('custom mod slots (EZ/HT/FL/SV/ACC/4K) sort cleanly, parse in Showcase, and calculate EZ/HT/FL attributes', async t => {
  const { baseUrl } = await startTestServer(t, { custom: true });

  const importRes = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'custom-match-config-v1',
      title: 'Custom Mod Cup',
      pool: [
        { label: 'TB1', beatmapId: 700999 },
        { label: 'SV2', beatmapId: 700010 },
        { label: 'FL1', beatmapId: 700005 },
        { label: 'EZ2', beatmapId: 700004 },
        { label: 'EZ1', beatmapId: 700003 },
        { label: 'HT1', beatmapId: 700006 },
        { label: 'ACC1', beatmapId: 700008 },
        { label: '4K1', beatmapId: 700009 },
        { label: 'NM1', beatmapId: 700001 },
        { label: 'FM1', beatmapId: 700007 },
      ],
    }),
  });
  assert.equal(importRes.status, 200);
  const body = await importRes.json();
  assert.deepEqual(
    body.snapshot.session.pool.map(e => `${e.mod}:${e.label}`),
    ['NM:NM1', 'EZ:EZ1', 'EZ:EZ2', 'HT:HT1', 'FL:FL1', 'FM:FM1', '4K:4K1', 'ACC:ACC1', 'SV:SV2', 'TB:TB1'],
  );

  const showcaseEntries = parseShowcasePool('EZ1 700003 Easy\nHT1 700006 Half\nFL1 700005 Flash\nSV1 700010 Speed\nTB1 700999 TB');
  assert.deepEqual(showcaseEntries.map(e => `${e.mod}:${e.label}`), ['EZ:EZ1', 'HT:HT1', 'FL:FL1', 'SV:SV1', 'TB:TB1']);

  assert.equal(testModForCategory('EZ'), 'EZ');
  assert.equal(testModForCategory('HT'), 'HT');
  assert.equal(testModForCategory('FL'), 'FL');
  assert.equal(testModForCategory('NC'), 'DT');
  assert.equal(testModForCategory('SV'), 'NM');

  const ezCalc = await calculateBeatmap(calculationFixture(), 'EZ');
  assert.ok(Math.abs(ezCalc.cs - 2) < 0.001);
  assert.equal(ezCalc.clockRate, 1);

  const htCalc = await calculateBeatmap(calculationFixture(), 'HT');
  assert.equal(htCalc.clockRate, 0.75);

  const flCalc = await calculateBeatmap(calculationFixture(), 'FL');
  assert.equal(flCalc.clockRate, 1);
  assert.ok(Math.abs(flCalc.cs - 4) < 0.001);
});

test('tournament bundle imports once, tolerates dead public flag URLs, switches matches offline from cache, and exports losslessly', async t => {
  let remoteFetches = 0;
  const mockFetch = async url => {
    remoteFetches++;
    const href = String(url);
    if (href === 'https://cdn.example.com/team-b.svg') {
      return new Response(SAFE_SVG, { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
    }
    if (href === 'https://cdn.example.com/missing.png') {
      return new Response('missing', { status: 404 });
    }
    return new Response('not found', { status: 404 });
  };

  const { baseUrl, dir, store } = await startTestServer(t, { custom: true, fetchImpl: mockFetch });

  // Download sample template works even before any bundle is imported.
  const tplRes = await fetch(`${baseUrl}/api/custom-match/bundle?template=1`);
  assert.equal(tplRes.status, 200);
  const tpl = await tplRes.json();
  assert.equal(tpl.format, 'custom-tournament-bundle-v1');
  assert.ok(tpl.pools[0].entries.some(e => e.label === 'EZ1'));

  // Private/SSRF flag inside a bundle is still strictly rejected.
  const ssrfRes = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'custom-tournament-bundle-v1',
      teams: [{ id: 'bad', name: 'Bad', flag: 'http://127.0.0.1/secret.png' }],
    }),
  });
  assert.equal(ssrfRes.status, 400);

  // Import full bundle (supports team name / pool name matching in matches[]).
  const bundlePayload = {
    format: 'custom-tournament-bundle-v1',
    tournament: {
      title: 'Sheet Community Cup 2026',
      mode: '4v4',
      banCount: 2,
      accentColor: '#0f766e',
      logo: TINY_PNG_DATA_URI,
      bpPreset: 'single-ban-alternate',
    },
    teams: [
      { id: 't-red', name: 'Red Hawks', flag: TINY_PNG_DATA_URI, roster: ['Alice,1001,C', 'Bob,1002,T2'] },
      { id: 't-blue', name: 'Blue Waves', flag: 'https://cdn.example.com/team-b.svg', roster: [{ name: 'Carol', osuId: 2001, tier: 'C' }] },
      { id: 't-dead', name: 'Missing Flag FC', flag: 'https://cdn.example.com/missing.png', roster: ['Dave,3001'] },
    ],
    pools: [
      {
        id: 'ro16',
        name: 'RO16',
        stageName: 'Round of 16',
        bestOf: 9,
        maps: 'NM1 801001 Map A\nEZ1 801002 Easy Map\nTB1 801999 Tiebreaker',
      },
      {
        id: 'gf',
        name: 'Grand Final Pool',
        stageName: 'Grand Final',
        bestOf: 13,
        entries: [
          { label: 'NM1', beatmapId: 802001, title: 'GF NM1' },
          { label: 'FL1', beatmapId: 802002, title: 'GF FL1' },
          { label: 'TB1', beatmapId: 802999, title: 'GF TB' },
        ],
      },
    ],
    matches: [
      { id: 'm1', label: 'M1 · 20:00', poolId: 'RO16', teamA: 'Red Hawks', teamB: 'Blue Waves' },
      { id: 'm2', label: 'GF · 22:00', poolId: 'gf', teamA: 't-blue', teamB: 't-dead' },
    ],
  };

  const impRes = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bundlePayload),
  });
  assert.equal(impRes.status, 200);
  const impBody = await impRes.json();
  assert.equal(impBody.kind, 'bundle');
  assert.equal(impBody.cachedFlags, 2);
  assert.equal(impBody.warnings.length, 1);
  assert.match(impBody.warnings[0], /Missing Flag FC/);
  assert.equal(store.state.match.title, 'Sheet Community Cup 2026');
  assert.equal(store.state.match.accentColor, '#0f766e');

  // Cached bundle flag preview works locally.
  const bundleFlagRes = await fetch(`${baseUrl}/api/custom-match/bundle/flag/t-blue`);
  assert.equal(bundleFlagRes.status, 200);
  assert.equal(bundleFlagRes.headers.get('content-type'), 'image/svg+xml');

  // Apply Match 1 without hitting remote network again.
  const fetchesBeforeApply = remoteFetches;
  const apply1 = await fetch(`${baseUrl}/api/custom-match/bundle/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ matchId: 'm1', reset: false }),
  });
  assert.equal(apply1.status, 200);
  assert.equal(remoteFetches, fetchesBeforeApply, 'switching matches from bundle must use local cache with zero remote fetches');
  assert.equal(store.state.match.teams.a.name, 'Red Hawks');
  assert.equal(store.state.match.teams.b.name, 'Blue Waves');
  assert.equal(store.state.match.stageName, 'Round of 16');
  assert.equal(store.state.match.bestOf, 9);
  assert.ok(store.state.match.teams.a.flagUpdatedAt);
  assert.ok(store.state.match.teams.b.flagUpdatedAt);
  assert.equal((await fetch(`${baseUrl}/api/custom-flag/b`)).headers.get('content-type'), 'image/svg+xml');

  // Record a Ban in Match 1, then verify switching to Match 2 (different pool) conflicts unless reset: true.
  await store.command({
    id: randomUUID(),
    version: store.state.version,
    type: 'apply-pool-action',
    payload: { entryId: 'ro16:NM1', action: 'ban', team: 'a', slot: 0 },
  });
  const conflictApply = await fetch(`${baseUrl}/api/custom-match/bundle/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ matchId: 'm2', reset: false }),
  });
  assert.equal(conflictApply.status, 409);

  // Switch to Match 2 with reset: true archives Match 1, switches flags (blue -> left, dead-link team -> no flag) offline.
  const apply2 = await fetch(`${baseUrl}/api/custom-match/bundle/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ matchId: 'm2', reset: true }),
  });
  assert.equal(apply2.status, 200);
  assert.equal(remoteFetches, fetchesBeforeApply);
  assert.equal(store.state.match.stageName, 'Grand Final');
  assert.equal(store.state.match.bestOf, 13);
  assert.equal(store.state.match.teams.a.name, 'Blue Waves');
  assert.equal(store.state.match.teams.b.name, 'Missing Flag FC');
  assert.equal((await fetch(`${baseUrl}/api/custom-flag/a`)).headers.get('content-type'), 'image/svg+xml');
  assert.equal((await fetch(`${baseUrl}/api/custom-flag/b`)).status, 404);
  const archives = await readdir(join(dir, 'archive'));
  assert.ok(archives.length >= 1);

  // Export bundle contains inline Data URIs for cached logo + team flags.
  const exportBundleRes = await fetch(`${baseUrl}/api/custom-match/bundle?download=1`);
  assert.equal(exportBundleRes.status, 200);
  const exportedBundle = await exportBundleRes.json();
  assert.equal(exportedBundle.tournament.logo, TINY_PNG_DATA_URI);
  assert.equal(exportedBundle.teams.find(team => team.id === 't-red').flag, TINY_PNG_DATA_URI);
  assert.equal(exportedBundle.teams.find(team => team.id === 't-blue').flag, SAFE_SVG_DATA_URI);

  // Clear bundle.
  const delRes = await fetch(`${baseUrl}/api/custom-match/bundle`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
  const afterDel = await (await fetch(`${baseUrl}/api/custom-match/bundle`)).json();
  assert.equal(afterDel.bundle, null);
});

test('tournament bundle preserves cached flags/logo across text-only reimports, merge patches, and direct pool upserts', async t => {
  const { baseUrl, store } = await startTestServer(t, { custom: true });

  // Week 1: initial full bundle with logo + two team flags + RO16 pool only.
  const week1 = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'custom-tournament-bundle-v1',
      tournament: { title: 'Weekly Cup', logo: TINY_PNG_DATA_URI, bpPreset: 'single-ban-alternate' },
      teams: [
        { id: 'red', name: 'Red Hawks', flag: TINY_PNG_DATA_URI, roster: ['Alice,1001,C'] },
        { id: 'blue', name: 'Blue Waves', flag: SAFE_SVG_DATA_URI, roster: ['Bob,2001,C'] },
      ],
      pools: [
        { id: 'w1', name: 'Week 1', stageName: 'Swiss 1', bestOf: 9, maps: 'NM1 901001 Map1\nTB1 901999 TB1' },
      ],
      matches: [
        { id: 'w1-m1', label: 'W1 M1', poolId: 'w1', teamA: 'Red Hawks', teamB: 'Blue Waves' },
      ],
    }),
  });
  assert.equal(week1.status, 200);

  // Export text-only JSON (includeAssets=0), add a pool in text, and re-import WITHOUT flag/logo fields.
  const textOnly = await (await fetch(`${baseUrl}/api/custom-match/bundle?download=1&includeAssets=0`)).json();
  assert.equal(textOnly.tournament.logo, undefined);
  assert.equal(textOnly.teams[0].flag, undefined);
  const reimportRes = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(textOnly),
  });
  assert.equal(reimportRes.status, 200);
  const reimportBody = await reimportRes.json();
  assert.equal(reimportBody.cachedFlags, 2);
  assert.equal(reimportBody.bundle.tournament.hasLogo, true);
  assert.equal((await fetch(`${baseUrl}/api/custom-match/bundle/flag/red`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/custom-match/bundle/flag/blue`)).status, 200);

  // Week 2: push a tiny merge patch with ONLY the new pool + new match referencing existing team names.
  const week2Merge = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'custom-tournament-bundle-v1',
      merge: true,
      pools: [
        { id: 'w2', name: 'Week 2', stageName: 'Swiss 2', bestOf: 9, maps: 'NM1 902001 W2Map\nEZ1 902002 W2Easy\nTB1 902999 W2TB' },
      ],
      matches: [
        { id: 'w2-m1', label: 'W2 M1', poolId: 'w2', teamA: 'Blue Waves', teamB: 'Red Hawks' },
      ],
    }),
  });
  assert.equal(week2Merge.status, 200);
  const w2Body = await week2Merge.json();
  assert.equal(w2Body.merged, true);
  assert.equal(w2Body.bundle.teams.length, 2);
  assert.equal(w2Body.bundle.pools.length, 2);
  assert.equal(w2Body.bundle.matches.length, 2);
  assert.equal(w2Body.cachedFlags, 2);
  assert.equal(w2Body.warnings.length, 0);

  // Apply Week 2 match and confirm both cached flags transfer cleanly to live match.
  const applyW2 = await fetch(`${baseUrl}/api/custom-match/bundle/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ matchId: 'w2-m1', reset: true }),
  });
  assert.equal(applyW2.status, 200);
  assert.equal(store.state.match.stageName, 'Swiss 2');
  assert.equal(store.state.match.teams.a.name, 'Blue Waves');
  assert.equal((await fetch(`${baseUrl}/api/custom-flag/a`)).headers.get('content-type'), 'image/svg+xml');
  assert.equal((await fetch(`${baseUrl}/api/custom-flag/b`)).headers.get('content-type'), 'image/png');

  // Week 3: add and then update a pool directly via POST /api/custom-match/bundle/pool.
  const addPool = await fetch(`${baseUrl}/api/custom-match/bundle/pool`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Playoffs',
      stageName: 'Semifinals',
      bestOf: 11,
      entries: 'NM1 903001 Semi1\nHT1 903002 SemiHT\nTB1 903999 SemiTB',
    }),
  });
  assert.equal(addPool.status, 200);
  const addPoolBody = await addPool.json();
  assert.equal(addPoolBody.bundle.pools.length, 3);
  const newPoolId = addPoolBody.pool.id;

  const updatePoolRes = await fetch(`${baseUrl}/api/custom-match/bundle/pool`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: newPoolId,
      name: 'Playoffs Rev2',
      stageName: 'Semifinals',
      bestOf: 11,
      entries: 'NM1 903001 Semi1\nFL1 903003 SemiFL\nTB1 903999 SemiTB',
    }),
  });
  assert.equal(updatePoolRes.status, 200);
  const updatedPoolBody = await updatePoolRes.json();
  assert.equal(updatedPoolBody.bundle.pools.length, 3);
  assert.equal(updatedPoolBody.pool.name, 'Playoffs Rev2');
  assert.equal((await fetch(`${baseUrl}/api/custom-match/bundle/flag/red`)).status, 200);

  // Explicit flag: null clears only that team's cached flag while keeping the other team's flag.
  const clearOneFlag = await fetch(`${baseUrl}/api/custom-match/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'custom-tournament-bundle-v1',
      merge: true,
      teams: [{ id: 'red', name: 'Red Hawks', flag: null }],
    }),
  });
  assert.equal(clearOneFlag.status, 200);
  assert.equal((await fetch(`${baseUrl}/api/custom-match/bundle/flag/red`)).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/custom-match/bundle/flag/blue`)).status, 200);
});
