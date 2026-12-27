import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  analyzeLdcBindings,
  DEFAULT_LDC_MASK,
  evaluateLdcRoom,
  calculateLdcPlayerContribution,
  LDC_AUTO_AWARD_MIN_MARGIN,
  LDC_ROUNDS,
  LDC_S2_RULE,
  LDC_S2_VERSION,
  normalizeLdcMask,
  normalizeLdcS2Config,
  parseLdcImportFile,
  parseLdcParameterJson,
  parseLdcV31Html,
  resolveUnmoddedScore,
} from '../server/session/ldc-s2.js';
import { captureSlotRects } from '../src/playing-layout.js';
import { captureTransform, modeSlots } from '../server/obs/presets.js';
import { SessionStore } from '../server/session/store.js';
import { newCustomSession, seriesOf } from '../server/session/model.js';
import { normalizeTosuV2 } from '../src/tosu.js';

const LOCAL_V31_HTML = '/Users/me/Downloads/LDC-S2全员曲线与追分v3.1.html';

// Reference BigInt formula copied verbatim from LDC-S2全员曲线与追分v3.1.html model()
function htmlReferenceScore(tier, multMicros, personalLineInt, rawScore) {
  const base = 850000 - 150000 * tier;
  const cap = base * 1.625;
  const M = BigInt(multMicros);
  const P = BigInt(personalLineInt) * M;
  const T = BigInt(base * 1.25) * 1000000n;
  const l = P < T ? P : T;
  const h = P < T ? T : P;
  const d = M * 400000000n;
  const limit = x => (x > 2000000000n ? 2000000000n : x);
  const mid = P <= T ? M * 60n : limit(M * 140n);
  const end = limit(M * 21n);
  const x = BigInt(rawScore) * M;
  let total = (x < l ? x : l) * 400n * M;
  if (x > l) total += ((x < h ? x : h) - l) * mid;
  if (x > h) total += (x - h) * end;
  return Math.min(cap, Number((total + d / 2n) / d));
}

function findCapScore(fn, cap) {
  let lo = 0;
  let hi = 1000000;
  while (fn(hi) < cap && hi < 1e10) hi *= 2;
  if (fn(hi) < cap) return null;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fn(mid) >= cap) hi = mid;
    else lo = mid;
  }
  return hi;
}

function buildSynthetic97Dataset() {
  const players = [];
  const counts = { 1: 24, 2: 24, 3: 24, 4: 25 };
  // Include key reference players with exact V3.1 parameters
  const presets = [
    ['Ledeau_Fox', 1, 800000, 980194, 977285, 973961, 973961],
    ['Crystal', 1, 811343, 970947, 966726, 961916, 961916],
    ['Sand-Star', 2, 1196820, 579034, 579034, 579034, 579034],
    ['zmyk', 2, 1722188, 402395, 375256, 343050, 343050],
    ['YRScarlet', 3, 1166205, 423197, 389441, 356713, 356713],
    ['mickeymouse', 3, 2146451, 303639, 274875, 247865, 247865],
    ['Sayori_yui', 4, 934386, 342369, 311578, 282367, 282367],
    ['xiaolinxiaolin', 4, 34772058, 15252, 13286, 11570, 11570],
  ];
  const byTier = { 1: [], 2: [], 3: [], 4: [] };
  for (const row of presets) byTier[row[1]].push(row);
  for (const tier of [1, 2, 3, 4]) {
    while (byTier[tier].length < counts[tier]) {
      const idx = byTier[tier].length + 1;
      byTier[tier].push([`TestT${tier}_${idx}`, tier, 1000000 + tier * 200000 + idx * 1000, 500000 - tier * 50000, 480000 - tier * 50000, 460000 - tier * 50000, 460000 - tier * 50000]);
    }
    players.push(...byTier[tier]);
  }
  const html = `<!doctype html><script>const players=${JSON.stringify(players)};throw new Error("MUST_NOT_EXECUTE");</script>`;
  return { html, rawRows: players };
}

function makeFrame({ ipcState = 3, mapId = 101, clients = [], scoreVisible = true, leftTotal = null, rightTotal = null } = {}) {
  const sum = side => clients.filter(c => c.side === side).reduce((acc, c) => acc + (c.score ?? 0), 0);
  return normalizeTosuV2({
    state: { number: ipcState === 4 ? 7 : ipcState === 3 ? 2 : 5 },
    beatmap: { id: mapId, title: 'Test Beatmap' },
    tourney: {
      ipcState,
      scoreVisible,
      team: { left: 'Team Alpha', right: 'Team Beta' },
      totalScore: { left: leftTotal ?? sum('left'), right: rightTotal ?? sum('right') },
      clients: clients.map(c => ({
        ipcId: c.ipcId,
        team: c.side,
        user: { id: c.osuId, name: c.name },
        play: {
          score: c.score,
          ...(c.unmoddedScore !== undefined ? { unmoddedScore: c.unmoddedScore } : {}),
          mods: { name: c.mods ?? 'NF' },
          hits: { '0': 0, '50': 0, '100': 0, '300': ipcState === 4 ? 500 : 250 },
        },
      })),
    },
  });
}

test('LDC S2 V3.1 Finals exact public samples: xiaolinxiaolin and Ledeau_Fox', () => {
  const xiaoCases = [
    [10000, 317564],
    [20000, 340804],
    [30000, 359059],
    [1000000, 406250],
  ];
  for (const [rawScore, expected] of xiaoCases) {
    const res = calculateLdcPlayerContribution({
      tier: 4,
      multiplier: '34.772058',
      personalLine: '11570',
      rawScore,
    });
    assert.equal(res.contribution, expected, `xiaolinxiaolin S=${rawScore}`);
  }

  const fox = calculateLdcPlayerContribution({
    tier: 1,
    multiplier: '0.800000',
    personalLine: '973961',
    rawScore: 1000000,
  });
  assert.equal(fox.contribution, 782293);
  assert.equal(fox.zone, 'personal-soft');
  assert.equal(fox.order, 'personal-first');
});

test('LDC S2 V3.1 exhaustive 97 players x 4 stages parity against HTML model()', () => {
  let html = null;
  let sourceName = 'synthetic';
  if (existsSync(LOCAL_V31_HTML)) {
    try {
      html = readFileSync(LOCAL_V31_HTML, 'utf8');
      sourceName = 'LDC-S2全员曲线与追分v3.1.html';
    } catch {
      html = null;
    }
  }
  if (!html) html = buildSynthetic97Dataset().html;
  const parsed = parseLdcV31Html(html, { sourceName });

  assert.equal(parsed.counts[1], 24);
  assert.equal(parsed.counts[2], 24);
  assert.equal(parsed.counts[3], 24);
  assert.equal(parsed.counts[4], 25);
  assert.equal(parsed.counts.total, 97);
  assert.equal(parsed.precisionMode, 'public-estimate');

  let checks = 0;
  for (const player of parsed.players) {
    const multMicros = Math.round(Number(player.multiplier) * 1000000);
    const base = 850000 - 150000 * player.tier;
    const cap = base * 1.625;
    const tRaw = (base * 1.25 * 1000000) / multMicros;

    for (const round of LDC_ROUNDS) {
      const pInt = Number(player.personalLines[round.id]);
      const L = Math.min(pInt, tRaw);
      const H = Math.max(pInt, tRaw);
      const refFn = s => htmlReferenceScore(player.tier, multMicros, pInt, s);
      const sCap = findCapScore(refFn, cap);

      const candidates = new Set([
        0,
        1,
        Math.max(0, Math.floor(L) - 1),
        Math.max(0, Math.floor(L)),
        Math.ceil(L),
        Math.ceil(L) + 1,
        Math.max(0, Math.floor(H) - 1),
        Math.max(0, Math.floor(H)),
        Math.ceil(H),
        Math.ceil(H) + 1,
        1000000,
        1050000,
        1250000,
        2000000,
      ]);
      if (sCap !== null) {
        candidates.add(Math.max(0, sCap - 1));
        candidates.add(sCap);
        candidates.add(sCap + 1);
      }

      for (const s of candidates) {
        const expected = refFn(s);
        const actual = calculateLdcPlayerContribution({
          tier: player.tier,
          multiplier: player.multiplier,
          personalLine: player.personalLines[round.id],
          rawScore: s,
        }).contribution;
        assert.equal(
          actual,
          expected,
          `Mismatch for ${player.name} (${round.id}) S=${s}: got ${actual}, expected ${expected}`,
        );
        checks++;
      }
    }
  }
  assert.ok(checks >= 97 * 4 * 12, `Expected extensive point coverage, checked ${checks} points`);
});

test('LDC S2 V3.1 boundary cases: P === T, both orders, 5x slope cap, and full-precision decimals', () => {
  // 1) P === T (T4: B=250000, C=312500, M=1.25 -> T=250000 = P)
  const eq = calculateLdcPlayerContribution({ tier: 4, multiplier: '1.25', personalLine: '250000', rawScore: 350000 });
  assert.equal(eq.order, 'equal');
  // 0..250000 @ 1.25 = 312500; 250000..350000 @ 0.0525*1.25 = 0.065625 -> +6562.5 -> 319063
  assert.equal(eq.contribution, 319063);
  assert.equal(eq.zone, 'dual-soft');

  // 2) Personal line first (P < T): T3 (B=400000, C=500000), M=1.0, T=500000, P=300000
  const pf = calculateLdcPlayerContribution({ tier: 3, multiplier: '1.0', personalLine: '300000', rawScore: 600000 });
  assert.equal(pf.order, 'personal-first');
  // 300000*1 + 200000*0.15 + 100000*0.0525 = 300000 + 30000 + 5250 = 335250
  assert.equal(pf.contribution, 335250);
  assert.equal(pf.zone, 'dual-soft');

  // 3) Tier line first (T < P) WITH 5x middle cap: T4 (C=312500), M=20 -> T=15625, P=25625
  // 0.35 * 20 = 7 -> capped to 5!
  const tfMidCap = calculateLdcPlayerContribution({ tier: 4, multiplier: '20', personalLine: '25625', rawScore: 25625 });
  assert.equal(tfMidCap.order, 'tier-first');
  // 312500 + (25625 - 15625) * 5 = 362500
  assert.equal(tfMidCap.contribution, 362500);

  // 4) 5x upper cap: T4 (C=312500), M=120 -> T=2604.1666..., P=3000
  // 0.0525 * 120 = 6.3 -> capped to 5!
  // Base slope [0, T] is NOT capped at 5x: at S=1000 -> 120000!
  const baseNoCap = calculateLdcPlayerContribution({ tier: 4, multiplier: '120', personalLine: '3000', rawScore: 1000 });
  assert.equal(baseNoCap.contribution, 120000);
  // At S=4000: [0,T]=312500, [T,3000]=(3000-2604.1666...)*5=1979.1666..., [3000,4000]=1000*5=5000 -> 319479.1666 -> 319479
  const upperCap = calculateLdcPlayerContribution({ tier: 4, multiplier: '120', personalLine: '3000', rawScore: 4000 });
  assert.equal(upperCap.contribution, 319479);

  // 5) Full-precision decimal string preserved without IEEE-754 truncation
  const exact = parseLdcParameterJson({
    precisionMode: 'official-exact',
    players: [{
      name: 'ExactPlayer',
      tier: 1,
      multiplier: '0.800000123456789',
      personalLines: { r1: '900000.5', r2: '900000.5', finals: '900000.5', gf: '900000.5' },
    }],
  });
  assert.equal(exact.precisionMode, 'official-exact');
  assert.equal(exact.players[0].multiplier, '0.800000123456789');
  assert.equal(exact.players[0].personalLines.r1, '900000.5');
});

test('official JSON retains numeric tokens at a half-point boundary', () => {
  const dataset = parseLdcParameterJson(`{"precisionMode":"official-exact","players":[
    {"name":"A","tier":1,"multiplier":1.00000099999999999999,"personalLines":[800000.00000000000001,1,1,1]}
  ]}`);
  const [player] = dataset.players;
  assert.equal(player.personalLines.r1, '800000.00000000000001');
  assert.equal(player.multiplier, '1.00000099999999999999');
  assert.equal(calculateLdcPlayerContribution({ ...player, personalLine: player.personalLines.r1, rawScore: 500000 }).contribution, 500000);
});

test('static HTML parser rejects invalid counts and does not execute embedded scripts', () => {
  const badHtml = '<script>process.exit(1); const players=[["A",1,1000000,500000,500000,500000,500000]];</script>';
  assert.throws(() => parseLdcV31Html(badHtml), /公示人数校验未通过/);
  assert.throws(() => parseLdcImportFile('<html><body>no array</body></html>'), /未在 HTML 中找到 players/);
});

test('stable uses modded client scores and supports ScoreV2 single and combo mods (HD/HR/DT/NC)', () => {
  assert.equal(resolveUnmoddedScore({ score: 500000, mods: 'NF' }).unmoddedScore, 500000);
  assert.equal(resolveUnmoddedScore({ score: 500000, mods: 'None' }).unmoddedScore, 500000);
  assert.equal(resolveUnmoddedScore({ score: 500000, mods: 'NFV2' }).unmoddedScore, 500000);
  assert.equal(resolveUnmoddedScore({ score: 1044691, mods: 'HR', unmoddedScore: 985558 }).unmoddedScore, 985558);

  for (const [mods, score, expected, expectedPct] of [
    ['NFHDv2', 473354, 446560, 106],
    ['hr+nf', 110000, 100000, 110],
    ['DTNFv2', 702930, 585775, 120],
    ['NC', 702930, 585775, 120],
    ['DTNC', 702930, 585775, 120],
    ['DT', 3, 3, 120],
    ['HD', 0, 0, 106],
    ['HDHR', 583000, 500000, 116.6],
    ['NFHDHRv2', 583006, 500005, 116.6],
    ['HDDT', 636000, 500000, 127.2],
    ['HDNC', 636000, 500000, 127.2],
    ['HRDT', 660000, 500000, 132],
    ['HDHRDT', 699600, 500000, 139.92],
  ]) {
    const res = resolveUnmoddedScore({ mods, score });
    assert.equal(res.status, 'estimated', `mods=${mods}`);
    assert.equal(res.clientScore, score);
    assert.equal(res.unmoddedScore, expected, `mods=${mods}`);
    assert.equal(res.modPercent, expectedPct, `mods=${mods}`);
  }
  for (const mods of ['HDHD', 'HRHR', 'DTDT', 'DTNCNC', 'EZ', 'NFEZ', 'HT', 'FL', '', null, undefined]) {
    const res = resolveUnmoddedScore({ score: 654321, mods });
    assert.equal(res.status, 'unverified-mod', `mods=${String(mods)}`);
    assert.equal(res.unmoddedScore, null);
    assert.equal(res.clientScore, 654321);
  }
});

test('SessionStore LDC S2 end-to-end: 8-window UID swap, raw-vs-contrib reversal, estimate no auto-award, disconnect/replay clear, and disable restores normal mode', async t => {
  const { html } = buildSynthetic97Dataset();
  const dataset = parseLdcV31Html(html);

  const initial = newCustomSession();
  initial.match.bestOf = 9;
  initial.match.exEnabled = true;
  initial.match.fmEzMultiplier = 1.5;
  initial.pool = [
    { id: 'NM1', beatmapId: 101, mod: 'NM', label: 'NM1', title: 'Map One', artist: '', difficulty: '' },
    { id: 'FM1', beatmapId: 102, mod: 'FM', label: 'FM1', title: 'Map FM', artist: '', difficulty: '' },
  ];

  const store = new SessionStore({ state: initial });
  t.after(() => store.close());
  let now = 10000;
  const cmd = (type, payload = {}) => store.command({ id: crypto.randomUUID(), version: store.state.version, type, payload });
  const feed = frame => store.frame(frame, now += 500);

  // Enable LDC S2 V3.1 on Finals (6.8*) with 8 confirmed players (T1..T4 each side)
  const bindings = [
    // Left team (Red): high raw score, lower multipliers (e.g. Ledeau_Fox 0.8x)
    { osuId: 1001, playerName: 'Ledeau_Fox', confirmed: true },
    { osuId: 1002, playerName: 'Sand-Star', confirmed: true },
    { osuId: 1003, playerName: 'YRScarlet', confirmed: true },
    { osuId: 1004, playerName: 'Sayori_yui', confirmed: true },
    // Right team (Blue): lower raw score, higher multipliers (including xiaolinxiaolin 34.772058x!)
    { osuId: 2001, playerName: 'Crystal', confirmed: true },
    { osuId: 2002, playerName: 'zmyk', confirmed: true },
    { osuId: 2003, playerName: 'mickeymouse', confirmed: true },
    { osuId: 2004, playerName: 'xiaolinxiaolin', confirmed: true },
  ];
  await cmd('set-ldc-s2', { enabled: true, round: 'finals', dataset, bindings });

  // Confirm binding analysis catches unmatched, missing UID and duplicates
  const analysis = analyzeLdcBindings(
    { ...store.state.match.ldcS2, bindings: [...bindings, { osuId: 9999, playerName: 'Ledeau_Fox', confirmed: true }] },
    {
      a: { name: 'Red', roster: [{ name: 'Ledeau_Fox', osuId: 1001 }, { name: 'MissingUidPlayer', osuId: null }] },
      b: { name: 'Blue', roster: [{ name: 'UnmatchedUser', osuId: 8888 }] },
    },
  );
  assert.equal(analysis.duplicates.length, 1);
  assert.equal(analysis.missingUid.length, 1);
  assert.equal(analysis.unmatched.length, 1);

  // Ready -> Playing with raw score Red > Blue, but LDC contribution Blue > Red!
  const rosterClients = [
    // Red total raw = 1,000,000 + 400,000 + 300,000 + 200,000 = 1,900,000
    { ipcId: 0, side: 'left', osuId: 1001, name: 'Ledeau_Fox', score: 1000000, mods: 'NF' }, // 782,293
    { ipcId: 1, side: 'left', osuId: 1002, name: 'Sand-Star', score: 400000, mods: 'NF' },   // 478,728
    { ipcId: 2, side: 'left', osuId: 1003, name: 'YRScarlet', score: 300000, mods: 'NF' },   // 349,862
    { ipcId: 3, side: 'left', osuId: 1004, name: 'Sayori_yui', score: 200000, mods: 'NF' },  // 186,877
    // Blue total raw = 800,000 + 340,000 + 240,000 + 30,000 = 1,410,000 (< Red raw 1,900,000!)
    { ipcId: 4, side: 'right', osuId: 2001, name: 'Crystal', score: 800000, mods: 'NF' },       // 649,074
    { ipcId: 5, side: 'right', osuId: 2002, name: 'zmyk', score: 340000, mods: 'NF' },          // 585,544
    { ipcId: 6, side: 'right', osuId: 2003, name: 'mickeymouse', score: 240000, mods: 'NF' },   // 502,262
    { ipcId: 7, side: 'right', osuId: 2004, name: 'xiaolinxiaolin', score: 30000, mods: 'NF' }, // 359,059
  ];

  await feed(makeFrame({ ipcState: 1, mapId: 101, clients: rosterClients.map(c => ({ ...c, score: 0 })) }));
  const playSnap = await feed(makeFrame({ ipcState: 3, mapId: 101, clients: rosterClients }));
  const score = playSnap.live.tosu.data.tourney.competitionScore;

  assert.equal(score.rule, LDC_S2_RULE);
  assert.equal(score.version, LDC_S2_VERSION);
  assert.equal(score.estimated, true);
  assert.equal(score.autoAwardAllowed, false);
  assert.equal(score.locked, true);
  assert.equal(score.round, 'finals');
  assert.equal(score.stageStar, '6.8');

  // Verify raw winner (Red) vs LDC contribution winner (Blue) is reversed!
  assert.ok(score.rawTotalScore.left > score.rawTotalScore.right, 'Raw Red > Raw Blue');
  assert.ok(score.totalScore.right > score.totalScore.left, 'LDC Blue > LDC Red');
  assert.equal(score.players.find(p => p.osuId === 1001).score, 782293);
  assert.equal(score.players.find(p => p.osuId === 2004).score, 359059);

  for (const clients of [rosterClients.slice(1), rosterClients.slice(4), [...rosterClients, rosterClients[0]]]) {
    const partial = await feed(makeFrame({ ipcState: 3, mapId: 101, clients }));
    const calc = partial.live.tosu.data.tourney.competitionScore;
    assert.equal(calc.totalScore.left, null);
    assert.equal(calc.totalScore.right, score.totalScore.right);
    assert.ok(calc.lineupIssues.length);
  }

  // Mid-map round change MUST NOT affect locked parameters for this in-progress run
  await cmd('set-ldc-s2', { round: 'r1', enabled: false });
  const stillLocked = await feed(makeFrame({ ipcState: 3, mapId: 101, clients: rosterClients }));
  assert.equal(stillLocked.live.tosu.data.tourney.competitionScore.round, 'finals');
  assert.equal(stillLocked.live.tosu.data.tourney.competitionScore.players.find(p => p.osuId === 2004).score, 359059);

  // Swap ipcId slots (e.g. ipcId 0 <-> ipcId 3, ipcId 4 <-> ipcId 7): parameters MUST follow UID, position follows ipcId!
  const swappedClients = rosterClients.map(c => {
    if (c.ipcId === 0) return { ...c, ipcId: 3 };
    if (c.ipcId === 3) return { ...c, ipcId: 0 };
    if (c.ipcId === 4) return { ...c, ipcId: 7 };
    if (c.ipcId === 7) return { ...c, ipcId: 4 };
    return c;
  });
  const swappedSnap = await feed(makeFrame({ ipcState: 3, mapId: 101, clients: swappedClients }));
  const swappedScore = swappedSnap.live.tosu.data.tourney.competitionScore;
  const foxAfterSwap = swappedScore.players.find(p => p.osuId === 1001);
  const xiaoAfterSwap = swappedScore.players.find(p => p.osuId === 2004);
  assert.equal(foxAfterSwap.ipcId, 3);
  assert.equal(foxAfterSwap.score, 782293);
  assert.equal(xiaoAfterSwap.ipcId, 4);
  assert.equal(xiaoAfterSwap.score, 359059);
  assert.deepEqual(swappedScore.totalScore, score.totalScore);

  // Stable Ranking in public-estimate mode MUST NOT auto-award!
  await feed(makeFrame({ ipcState: 4, mapId: 101, clients: swappedClients }));
  await feed(makeFrame({ ipcState: 4, mapId: 101, clients: swappedClients }));
  const rankSnap = await feed(makeFrame({ ipcState: 4, mapId: 101, clients: swappedClients }));
  assert.equal(store.state.mapResults.length, 0, 'Estimate mode must never auto-award');
  assert.deepEqual(seriesOf(store.state), { a: 0, b: 0 });
  assert.match(rankSnap.live.note, /预估模式不自动判胜/);

  assert.equal(rankSnap.live.tosu.data.tourney.competitionScore.rule, LDC_S2_RULE);
  await cmd('set-ldc-s2', { enabled: true });

  // Manual referee record saves version, stage, and player parameters cleanly
  await cmd('record-map-result', {
    entryId: 'NM1',
    winner: 'b',
    finalScore: { a: swappedScore.totalScore.left, b: swappedScore.totalScore.right },
    scoreCalculation: swappedScore,
  });
  assert.equal(store.state.mapResults.length, 1);
  assert.equal(store.state.mapResults[0].winner, 'b');
  assert.equal(store.state.mapResults[0].scoreCalculation.round, 'finals');
  assert.equal(store.state.mapResults[0].scoreCalculation.stageStar, '6.8');

  // Replay clears old result & lock; next run locks the newly selected round (r1 -> 6.4*)
  await cmd('replay-last-map');
  assert.equal(store.state.mapResults.length, 0);
  await feed(makeFrame({ ipcState: 1, mapId: 101, clients: rosterClients.map(c => ({ ...c, score: 0 })) }));
  const replayPlay = await feed(makeFrame({ ipcState: 3, mapId: 101, clients: rosterClients }));
  assert.equal(replayPlay.live.tosu.data.tourney.competitionScore.round, 'r1');
  assert.equal(replayPlay.live.tosu.data.tourney.competitionScore.stageStar, '6.4');

  // Mixed FM applies each player's own Mod. Unsupported EZ still needs confirmation.
  const fmWithHdAndEz = rosterClients.map((c, idx) =>
    idx === 0 ? { ...c, mods: 'HD' } : idx === 4 ? { ...c, mods: 'EZ' } : c,
  );
  await feed(makeFrame({ ipcState: 1, mapId: 102, clients: fmWithHdAndEz }));
  const fmSnap = await feed(makeFrame({ ipcState: 3, mapId: 102, clients: fmWithHdAndEz }));
  const fmScore = fmSnap.live.tosu.data.tourney.competitionScore;
  assert.equal(fmScore.rule, LDC_S2_RULE);
  assert.ok(fmScore.totalScore.left > 0);
  assert.equal(fmScore.totalScore.right, null);
  assert.equal(fmScore.players[0].scoreStatus, 'estimated');
  assert.equal(fmScore.players[0].unmoddedScore, 943396);
  assert.equal(fmScore.players[0].baseContribution, 754717);
  assert.equal(fmScore.players[0].score, 800000);
  assert.equal(fmScore.players.find(p => p.osuId === 1001).rawScore, 1000000);
  assert.equal(fmScore.players.find(p => p.osuId === 2001).scoreStatus, 'unverified-mod');

  const correction = { runId: fmScore.runId, osuId: 1001, side: 'left', clientScore: 1000000, mods: 'HD', score: 900000 };
  const correct = data => cmd('ldc-referee-score', { ...correction, ...data });
  await assert.rejects(correct({}), /结算已变化/);
  const rank = clients => feed(makeFrame({ ipcState: 4, mapId: 102, clients }));
  await rank(fmWithHdAndEz);
  await assert.rejects(correct({ runId: 'previous' }), /结算已变化/);
  await assert.rejects(correct({ clientScore: 12 }), /成绩或 Mod/);
  await assert.rejects(correct({ score: -1 }), /非负整数/);
  const corrected = (await correct({})).live.tosu.data.tourney.competitionScore;
  assert.equal(corrected.players[0].unmoddedScore, 900000);
  assert.equal(corrected.players[0].rawScore, 1000000);
  assert.equal(corrected.players[0].score, 763200);
  assert.equal(corrected.players[0].refereeConfirmed, true);
  assert.ok(corrected.totalScore.left > 0);
  assert.equal(corrected.totalScore.right, null);
  assert.equal((await correct({ score: null })).live.tosu.data.tourney.competitionScore.totalScore.left, fmScore.totalScore.left);
  await correct({});
  await correct({ osuId: 2001, side: 'right', clientScore: 800000, mods: 'EZ', score: 1100000 });
  const totals = (await rank(fmWithHdAndEz)).live.tosu.data.tourney.competitionScore;
  assert.ok(totals.totalScore.left && totals.totalScore.right);
  assert.equal(totals.autoAwardAllowed, false);
  const changed = await rank(fmWithHdAndEz.map((c,i) => i === 0 ? { ...c, score: 1000001 } : c));
  assert.equal(changed.live.tosu.data.tourney.competitionScore.players[0].refereeConfirmed, undefined);
  const restored = await rank(fmWithHdAndEz);
  assert.equal(restored.live.tosu.data.tourney.competitionScore.totalScore.left, fmScore.totalScore.left);
  assert.ok(restored.live.tosu.data.tourney.competitionScore.totalScore.right);
  const restarted = await feed(makeFrame({ ipcState: 3, mapId: 102, clients: fmWithHdAndEz }));
  assert.equal(restarted.live.tosu.data.tourney.competitionScore.totalScore.right, null);

  // Disconnect clears stale live data and activeRun lock
  await store.sourceStatus('disconnected');
  assert.equal(store.snapshot().live.tosu.data, null);

  // Persist & reload from disk preserves ldcS2 cleanly
  const dir = await mkdtemp(join(tmpdir(), 'ldc-s2-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  store.file = join(dir, 'session.json');
  await store.save(store.state);
  const reopened = await SessionStore.open(store.file);
  t.after(() => reopened.close());
  assert.equal(reopened.state.match.ldcS2.enabled, true);
  assert.equal(reopened.state.match.ldcS2.dataset.players.length, 97);

  // Turn OFF LDC S2 -> existing FM EZ & auto-award work normally again!
  await cmd('set-ldc-s2', { enabled: false });
  const fmNormalClients = [
    { ipcId: 0, side: 'left', osuId: 1001, name: 'Ledeau_Fox', score: 400000, mods: 'NFEZ' },
    { ipcId: 4, side: 'right', osuId: 2001, name: 'Crystal', score: 500000, mods: 'NF' },
  ];
  await feed(makeFrame({ ipcState: 1, mapId: 102, clients: fmNormalClients.map(c => ({ ...c, score: 0 })) }));
  await feed(makeFrame({ ipcState: 3, mapId: 102, clients: fmNormalClients }));
  await cmd('set-ldc-s2', { enabled: true });
  await feed(makeFrame({ ipcState: 4, mapId: 102, clients: fmNormalClients }));
  await feed(makeFrame({ ipcState: 4, mapId: 102, clients: fmNormalClients }));
  assert.equal(store.state.mapResults.length, 1);
  assert.equal(store.state.mapResults[0].scoreCalculation.rule, 'fm-ez-v1');
  assert.deepEqual(store.state.mapResults[0].finalScore, { a: 600000, b: 500000 });
  assert.equal(store.state.mapResults[0].winner, 'a');
});


test('LDC rounds before and after the curve, preserves stable scores and blocks estimated wins with exact parameters', () => {
  const lock = { precisionMode: 'official-exact', officialRulesVerified: true, round: 'r1', playersByUid: {} };
  const players = Array.from({ length: 8 }, (_, i) => {
    const tier = i % 4 + 1;
    const osuId = i + 1;
    lock.playersByUid[osuId] = { tier, multiplier: '1.5', personalLine: '400000' };
    return { osuId, ipcId: i, side: i < 4 ? 'left' : 'right', mods: 'NF', score: 100000 };
  });
  Object.assign(players[0], { mods: 'NFHDv2', score: 473354 });
  Object.assign(players[1], { mods: 'HR', score: 110000, unmoddedScore: 99999 });
  Object.assign(players[2], { mods: 'HDHR', score: 233200 }); // unmodded 200000 -> base 300000 -> *1.166 = 349800
  Object.assign(players[3], { mods: 'DT', score: 1200000 });
  const result = evaluateLdcRoom({}, { tourney: { ipcState: 4, players } }, lock);
  assert.equal(result.players[0].rawScore, 473354);
  assert.equal(result.players[0].unmoddedScore, 446560);
  assert.equal(result.players[0].baseContribution, 610476);
  assert.equal(result.players[0].score, 647105);
  assert.equal(result.players[1].score, 164999);
  assert.equal(result.players[2].rawScore, 233200);
  assert.equal(result.players[2].unmoddedScore, 200000);
  assert.equal(result.players[2].baseContribution, 300000);
  assert.equal(result.players[2].score, 349800);
  assert.equal(result.players[3].zone, 'capped');
  assert.equal(result.players[3].score, 487500);
  assert.equal(result.totalScore.left, 1649404);
  assert.equal(result.totalScore.right, 600000);
  assert.equal(result.estimated, true);
  assert.equal(result.autoAwardAllowed, false);
});

test('LDC mask alignment defaults, normalization, legacy session compatibility, and shared OBS capture rects', async t => {
  assert.deepEqual(DEFAULT_LDC_MASK, { align: 'top-center', width: 188, height: 44, offsetX: 0, offsetY: 0, opacity: 100 });
  assert.deepEqual(normalizeLdcMask(undefined), DEFAULT_LDC_MASK);
  assert.deepEqual(
    normalizeLdcMask({ width: 196, height: 46, offsetX: -12, offsetY: 4 }),
    { align: 'top-center', width: 196, height: 46, offsetX: -12, offsetY: 4, opacity: 100 },
  );
  assert.deepEqual(
    normalizeLdcMask({ align: 'top-right', width: 999, height: 10, offsetX: -500, offsetY: 500, opacity: 20 }),
    { align: 'top-right', width: 320, height: 32, offsetX: -120, offsetY: 120, opacity: 40 },
  );
  assert.equal(normalizeLdcMask({ align: 'invalid', opacity: 150 }).align, 'top-center');
  assert.equal(normalizeLdcMask({ align: 'invalid', opacity: 150 }).opacity, 100);

  // Legacy session saved without mask.align/opacity loads cleanly and preserves values when updating
  const legacy = newCustomSession();
  legacy.match.ldcS2 = {
    enabled: true,
    round: 'r1',
    dataset: null,
    bindings: [],
    mask: { width: 196, height: 46, offsetX: 8, offsetY: 2 },
  };
  const dir = await mkdtemp(join(tmpdir(), 'ldc-mask-legacy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.json');
  const writer = new SessionStore({ state: legacy, file });
  t.after(() => writer.close());
  await writer.save(writer.state);

  const reopened = await SessionStore.open(file);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.state.match.ldcS2.mask, { width: 196, height: 46, offsetX: 8, offsetY: 2 });

  const patched = normalizeLdcS2Config({ mask: { align: 'top-right' } }, reopened.state.match.ldcS2);
  assert.deepEqual(patched.mask, { align: 'top-right', width: 196, height: 46, offsetX: 8, offsetY: 2, opacity: 100 });

  await reopened.command({
    id: crypto.randomUUID(),
    version: reopened.state.version,
    type: 'set-ldc-s2',
    payload: { mask: { align: 'top-right', width: 188, height: 44, offsetX: -6, offsetY: 2, opacity: 78 } },
  });
  assert.deepEqual(reopened.state.match.ldcS2.mask, { align: 'top-right', width: 188, height: 44, offsetX: -6, offsetY: 2, opacity: 78 });

  // Shared OBS slot rects match captureTransform 1:1 for both 4:3 and 16:9
  for (const source of ['4x3', '16x9']) {
    const rects = captureSlotRects(source, 4);
    const positions = modeSlots(4);
    assert.equal(rects.length, 8);
    rects.forEach((rect, ipcId) => {
      const obs = captureTransform(positions[ipcId], source, 4);
      assert.equal(rect.ipcId, ipcId);
      assert.equal(rect.position, positions[ipcId]);
      assert.equal(rect.x, obs.positionX);
      assert.equal(rect.y, obs.positionY);
      assert.equal(rect.w, obs.boundsWidth);
      assert.equal(rect.h, obs.boundsHeight);
    });
  }
});

test('LDC opt-in estimate auto-award awards on >= 1000 margin and blocks close margins or unverified mods', async t => {
  const { html } = buildSynthetic97Dataset();
  const dataset = parseLdcV31Html(html);

  const initial = newCustomSession();
  initial.match.bestOf = 9;
  initial.pool = [
    { id: 'FM1', beatmapId: 201, mod: 'FM', label: 'FM1', title: 'Map Close', artist: '', difficulty: '' },
    { id: 'FM2', beatmapId: 202, mod: 'FM', label: 'FM2', title: 'Map Clear', artist: '', difficulty: '' },
  ];
  const store = new SessionStore({ state: initial });
  t.after(() => store.close());
  let now = 10000;
  const cmd = (type, payload = {}) => store.command({ id: crypto.randomUUID(), version: store.state.version, type, payload });
  const feed = frame => store.frame(frame, now += 700);

  const bindings = [
    { osuId: 1001, playerName: 'Ledeau_Fox', confirmed: true },
    { osuId: 1002, playerName: 'Sand-Star', confirmed: true },
    { osuId: 1003, playerName: 'YRScarlet', confirmed: true },
    { osuId: 1004, playerName: 'Sayori_yui', confirmed: true },
    { osuId: 2001, playerName: 'Crystal', confirmed: true },
    { osuId: 2002, playerName: 'zmyk', confirmed: true },
    { osuId: 2003, playerName: 'mickeymouse', confirmed: true },
    { osuId: 2004, playerName: 'xiaolinxiaolin', confirmed: true },
  ];
  await cmd('set-ldc-s2', { enabled: true, round: 'finals', allowEstimateAutoAward: true, dataset, bindings });
  assert.equal(store.state.match.ldcS2.allowEstimateAutoAward, true);

  // 1) Close margin (< 1000 pts) with identical exact players -> evaluateLdcRoom blocks autoAwardAllowed
  const closeLock = { precisionMode: 'public-estimate', officialRulesVerified: false, round: 'r1', playersByUid: {} };
  const closePlayers = Array.from({ length: 8 }, (_, i) => {
    const tier = (i % 4) + 1;
    const osuId = i + 1;
    closeLock.playersByUid[osuId] = { tier, multiplier: '1', personalLine: '600000' };
    return { osuId, ipcId: i, side: i < 4 ? 'left' : 'right', mods: 'NF', score: i === 0 ? 100500 : 100000 };
  });
  const closeEval = evaluateLdcRoom({ match: { ldcS2: { allowEstimateAutoAward: true } } }, { tourney: { ipcState: 4, players: closePlayers } }, closeLock);
  assert.equal(Math.abs(closeEval.totalScore.left - closeEval.totalScore.right), 500);
  assert.ok(500 < LDC_AUTO_AWARD_MIN_MARGIN);
  assert.equal(closeEval.closeMarginBlocked, true);
  assert.equal(closeEval.autoAwardAllowed, false);
  assert.match(closeEval.reason, /保护阈值/);

  // Exactly 1000 margin -> allowed!
  closePlayers[0].score = 101000;
  const edgeEval = evaluateLdcRoom({ match: { ldcS2: { allowEstimateAutoAward: true } } }, { tourney: { ipcState: 4, players: closePlayers } }, closeLock);
  assert.equal(Math.abs(edgeEval.totalScore.left - edgeEval.totalScore.right), 1000);
  assert.equal(edgeEval.closeMarginBlocked, false);
  assert.equal(edgeEval.autoAwardAllowed, true);

  // 2) Full SessionStore end-to-end auto-award with HDHR + public-estimate when margin >= 1000
  const clearClients = [
    { ipcId: 0, side: 'left', osuId: 1001, name: 'Ledeau_Fox', score: 900000, mods: 'HDHR' },
    { ipcId: 1, side: 'left', osuId: 1002, name: 'Sand-Star', score: 400000, mods: 'HD' },
    { ipcId: 2, side: 'left', osuId: 1003, name: 'YRScarlet', score: 300000, mods: 'HR' },
    { ipcId: 3, side: 'left', osuId: 1004, name: 'Sayori_yui', score: 200000, mods: 'NF' },
    { ipcId: 4, side: 'right', osuId: 2001, name: 'Crystal', score: 800000, mods: 'HDHR' },
    { ipcId: 5, side: 'right', osuId: 2002, name: 'zmyk', score: 340000, mods: 'HD' },
    { ipcId: 6, side: 'right', osuId: 2003, name: 'mickeymouse', score: 240000, mods: 'HR' },
    { ipcId: 7, side: 'right', osuId: 2004, name: 'xiaolinxiaolin', score: 30000, mods: 'NF' },
  ];
  await feed(makeFrame({ ipcState: 1, mapId: 202, clients: clearClients.map(c => ({ ...c, score: 0 })) }));
  await feed(makeFrame({ ipcState: 3, mapId: 202, clients: clearClients }));
  await feed(makeFrame({ ipcState: 4, mapId: 202, clients: clearClients }));
  await feed(makeFrame({ ipcState: 4, mapId: 202, clients: clearClients }));
  await feed(makeFrame({ ipcState: 4, mapId: 202, clients: clearClients }));

  assert.equal(store.state.mapResults.length, 1, 'Estimate auto-award records map result when opted in and margin >= 1000');
  assert.equal(store.state.mapResults[0].source, 'tosu');
  assert.equal(store.state.mapResults[0].scoreCalculation.rule, LDC_S2_RULE);
  assert.equal(seriesOf(store.state)[store.state.mapResults[0].winner], 1);
});
