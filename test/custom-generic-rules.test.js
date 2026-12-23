import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { newCustomSession, newSession, transition } from '../server/session/model.js';
import { SessionStore } from '../server/session/store.js';
import { competitionScore } from '../server/session/scoring.js';
import { captureTransform, modeSlots } from '../server/obs/presets.js';
import { createCustomLogoHandler } from '../server/custom-logo.js';
import { sessionFromTemplate } from '../server/custom-template.js';
import { ShowcaseStore } from '../server/showcase.js';
import { operatorNextStep } from '../ui/operatorHints.ts';

const cmd = (s, type, payload = {}) => transition(s, { id: randomUUID(), version: s.version, type, payload });
const set = (s, field, value) => cmd(s, 'setting', { field, value });

const pool = [
  { id: 'hd1', mod: 'HD', label: 'HD1', beatmapId: 9001, title: 'HD Map 1' },
  { id: 'hd2', mod: 'HD', label: 'HD2', beatmapId: 9002, title: 'HD Map 2' },
  { id: 'hr1', mod: 'HR', label: 'HR1', beatmapId: 9003, title: 'HR Map 1' },
  { id: 'dt1', mod: 'DT', label: 'DT1', beatmapId: 9004, title: 'DT Map 1' },
  { id: 'nm1', mod: 'NM', label: 'NM1', beatmapId: 9005, title: 'NM Map 1' },
  { id: 'fm1', mod: 'FM', label: 'FM1', beatmapId: 9006, title: 'FM Map 1' },
  { id: 'tb1', mod: 'TB', label: 'TB1', beatmapId: 9007, title: 'TB Map' },
];

test('custom match disables EX by default, supports opt-in EX, and guards 1v1', () => {
  let s = set(newCustomSession(), 'pool', pool);
  assert.equal(s.match.exEnabled, false);
  assert.throws(() => cmd(s, 'set-ex', { team: 'a' }), /未启用 EX/);

  // Enable EX on 4v4
  s = set(s, 'exEnabled', true);
  s = cmd(s, 'set-ex', { team: 'a' });
  assert.equal(s.ex.team, 'a');

  // Switching to 1v1 auto-disables EX and clears active EX
  s = set(s, 'mode', '1v1');
  assert.equal(s.match.mode, '1v1');
  assert.equal(s.match.exEnabled, false);
  assert.equal(s.ex.team, null);
  assert.throws(() => set(s, 'exEnabled', true), /1v1/);

  // 2v2 and 3v3 are allowed in custom match; non-custom still rejects 1v1/2v2
  s = set(s, 'mode', '2v2');
  assert.equal(s.match.mode, '2v2');
  s = set(s, 'mode', '3v3');
  assert.equal(s.match.mode, '3v3');
  assert.throws(() => set(newSession(), 'mode', '2v2'), /常规人数无效/);
});

test('custom match defaults FM EZ multiplier to 1 (off) and supports configurable multipliers', () => {
  const fmFrame = {
    beatmap: { id: 9006 },
    tourney: {
      ipcState: 4,
      teams: { left: 'Red', right: 'Blue' },
      totalScore: { left: 500000, right: 600000 },
      players: [
        { osuId: 101, side: 'left', mods: 'EZ', score: 500000 },
        { osuId: 201, side: 'right', mods: 'HD', score: 600000 },
      ],
    },
  };

  let s = set(newCustomSession(), 'pool', pool);
  assert.equal(s.match.fmEzMultiplier, 1);
  const raw = competitionScore(s, fmFrame, null, undefined);
  assert.equal(raw.rule, 'client');
  assert.deepEqual(raw.totalScore, { left: 500000, right: 600000 });

  // 1.75x EZ multiplier flips the winner cleanly
  s = set(s, 'fmEzMultiplier', 1.75);
  const boosted = competitionScore(s, fmFrame, null, undefined);
  assert.equal(boosted.rule, 'fm-ez-v1');
  assert.equal(boosted.multiplier, 1.75);
  assert.deepEqual(boosted.totalScore, { left: 875000, right: 600000 });

  assert.throws(() => set(s, 'fmEzMultiplier', 0.5), /1 到 3/);
  assert.throws(() => set(s, 'fmEzMultiplier', 4), /1 到 3/);
});

test('custom match supports configurable banCount (0..4) and allows same-mod bans by default', async t => {
  let s = set(newCustomSession(), 'pool', pool);
  assert.equal(s.match.allowSameModBan, true);
  assert.equal(s.match.banCount, 2);

  // Same team can ban HD1 and HD2 by default in custom match
  s = cmd(s, 'apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' });
  s = cmd(s, 'apply-pool-action', { entryId: 'hd2', action: 'ban', team: 'a' });
  assert.deepEqual(s.bans.a, ['hd1', 'hd2']);

  // Cannot enable same-mod restriction while duplicate HD bans exist
  assert.throws(() => set(s, 'allowSameModBan', false), /重复 Ban/);

  // Clear one HD ban, then restriction can be turned on and enforced
  s = cmd(s, 'apply-pool-action', { entryId: 'hd2', action: 'clear' });
  s = set(s, 'allowSameModBan', false);
  assert.throws(() => cmd(s, 'apply-pool-action', { entryId: 'hd2', action: 'ban', team: 'a' }), /重复 Ban/);

  // Re-enable same-mod ban and expand to 3 bans per team
  s = set(s, 'allowSameModBan', true);
  s = set(s, 'banCount', 3);
  assert.equal(s.bans.a.length, 3);
  s = cmd(s, 'apply-pool-action', { entryId: 'hd2', action: 'ban', team: 'a' });
  s = cmd(s, 'apply-pool-action', { entryId: 'hr1', action: 'ban', team: 'a' });
  assert.deepEqual(s.bans.a, ['hd1', 'hd2', 'hr1']);

  // Shrinking below filled slot is rejected
  assert.throws(() => set(s, 'banCount', 2), /已有记录/);

  // Persists & validates cleanly through SessionStore reload
  const dir = await mkdtemp(join(tmpdir(), 'custom-bans-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.json');
  const store = new SessionStore({ file, state: s });
  t.after(() => store.close());
  await store.save(store.state);
  const restored = await SessionStore.open(file);
  t.after(() => restored.close());
  assert.deepEqual(restored.state.bans.a, ['hd1', 'hd2', 'hr1']);

  // 0 bans disables ban actions cleanly
  let zero = set(set(newCustomSession(), 'pool', pool), 'banCount', 0);
  assert.deepEqual(zero.bans, { a: [], b: [] });
  assert.throws(() => cmd(zero, 'apply-pool-action', { entryId: 'hd1', action: 'ban', team: 'a' }), /0 Ban/);

  // 3-ban text BP rule works when banCount >= 3
  let rule3 = set(set(newCustomSession(), 'pool', pool), 'banCount', 3);
  rule3 = cmd(rule3, 'set-bp-rule', { value: 'ban red\nban red\nban red\nalternate blue' });
  assert.equal(rule3.bpCursor.current.kind, 'ban');
  assert.equal(rule3.bpCursor.queue.length, 2);
  assert.equal(rule3.bpCursor.queue[1].slot, 2);
});

test('OBS captureTransform and modeSlots match Paper & Ink 1920x1080 cutouts for all 8 combinations (1v1–4v4 × 4:3/16:9)', () => {
  assert.deepEqual(modeSlots(1), ['A1', 'B1']);
  assert.deepEqual(modeSlots(2), ['A1', 'A2', 'B1', 'B2']);
  assert.deepEqual(modeSlots(3), ['A1', 'A2', 'A3', 'B1', 'B2', 'B3']);
  assert.deepEqual(modeSlots(4), ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4']);

  const box = (pos, source, count) => {
    const t = captureTransform(pos, source, count);
    return [t.positionX, t.positionY, t.boundsWidth, t.boundsHeight];
  };

  // 1v1: full-width 960×720 (4:3) and 960×540 (16:9)
  assert.deepEqual(box('A1', '4x3', 1), [0, 86, 960, 720]);
  assert.deepEqual(box('B1', '4x3', 1), [960, 86, 960, 720]);
  assert.deepEqual(box('A1', '16x9', 1), [0, 176, 960, 540]);
  assert.deepEqual(box('B1', '16x9', 1), [960, 176, 960, 540]);

  // 2v2: full-width 480×360 row (4:3) and 608×342 2×2 per side (16:9)
  assert.deepEqual(box('A1', '4x3', 2), [0, 266, 480, 360]);
  assert.deepEqual(box('A2', '4x3', 2), [480, 266, 480, 360]);
  assert.deepEqual(box('B1', '4x3', 2), [960, 266, 480, 360]);
  assert.deepEqual(box('B2', '4x3', 2), [1440, 266, 480, 360]);
  assert.deepEqual(box('A1', '16x9', 2), [332, 98, 608, 342]);
  assert.deepEqual(box('A2', '16x9', 2), [332, 452, 608, 342]);
  assert.deepEqual(box('B1', '16x9', 2), [980, 98, 608, 342]);
  assert.deepEqual(box('B2', '16x9', 2), [980, 452, 608, 342]);

  // 3v3 (upright triangle: top 1 centered + bottom 2, zero shrink 480×360) & boolean EX legacy arg
  assert.deepEqual(box('A1', '4x3', 3), [240, 84, 480, 360]);
  assert.deepEqual(box('A2', '4x3', 3), [0, 448, 480, 360]);
  assert.deepEqual(box('A3', '4x3', 3), [480, 448, 480, 360]);
  assert.deepEqual(box('B1', '4x3', 3), [1200, 84, 480, 360]);
  assert.deepEqual(box('B2', '4x3', 3), [960, 448, 480, 360]);
  assert.deepEqual(box('B3', '4x3', 3), [1440, 448, 480, 360]);
  assert.deepEqual(box('A1', '16x9', 3), [240, 140, 480, 270]);
  assert.deepEqual(box('A2', '16x9', 3), [0, 482, 480, 270]);
  assert.deepEqual(box('B1', '16x9', 3), [1200, 140, 480, 270]);
  assert.deepEqual(box('A1', '4x3', true), [240, 84, 480, 360]);
  assert.deepEqual(box('A3', '4x3', false), [0, 448, 480, 360]);

  // 4v4: full-width 480×360 (4:3) and 480×270 (16:9)
  assert.deepEqual(box('A1', '4x3', 4), [0, 84, 480, 360]);
  assert.deepEqual(box('A4', '4x3', 4), [480, 448, 480, 360]);
  assert.deepEqual(box('B1', '4x3', 4), [960, 84, 480, 360]);
  assert.deepEqual(box('B4', '4x3', 4), [1440, 448, 480, 360]);
  assert.deepEqual(box('A1', '16x9', 4), [0, 140, 480, 270]);
  assert.deepEqual(box('B4', '16x9', 4), [1440, 482, 480, 270]);
});

test('custom match validates, persists, and propagates accentColor, showStreamChat and showVictoryRecap across session, template, next-match and Showcase', async t => {
  let s = newCustomSession();
  assert.equal(s.match.accentColor, '#d9483b');
  assert.equal(s.match.showStreamChat, false);
  assert.equal(s.match.showVictoryRecap, false);

  // Validation guards
  assert.throws(() => set(s, 'accentColor', 'red'), /Hex/);
  assert.throws(() => set(s, 'accentColor', '#123'), /Hex/);
  assert.throws(() => set(s, 'showStreamChat', 'yes'), /弹幕窗/);
  assert.throws(() => set(s, 'showVictoryRecap', 'yes'), /逐图战报/);
  assert.throws(() => set(newSession(), 'accentColor', '#1d4ed8'), /Hex/);
  assert.throws(() => set(newSession(), 'showVictoryRecap', true), /逐图战报/);

  // Valid updates + reset
  s = set(s, 'accentColor', '#0F766E');
  assert.equal(s.match.accentColor, '#0f766e');
  s = set(s, 'showStreamChat', true);
  assert.equal(s.match.showStreamChat, true);
  s = set(s, 'showVictoryRecap', true);
  assert.equal(s.match.showVictoryRecap, true);

  // Persist & reload through SessionStore
  const dir = await mkdtemp(join(tmpdir(), 'custom-theme-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.json');
  const store = new SessionStore({ file, state: s });
  t.after(() => store.close());
  await store.save(store.state);
  const restored = await SessionStore.open(file);
  t.after(() => restored.close());
  assert.equal(restored.state.match.accentColor, '#0f766e');
  assert.equal(restored.state.match.showStreamChat, true);
  assert.equal(restored.state.match.showVictoryRecap, true);

  // Showcase brand propagates accentColor and showStreamChat
  const showcase = new ShowcaseStore(restored, { websiteEnabled: false });
  await showcase.ready;
  assert.equal(showcase.snapshot().brand?.accentColor, '#0f766e');
  assert.equal(showcase.snapshot().brand?.showStreamChat, true);

  // next-match preserves accentColor, showStreamChat and showVictoryRecap
  await restored.command({ id: randomUUID(), version: restored.state.version, type: 'next-match', payload: {} });
  assert.equal(restored.state.match.accentColor, '#0f766e');
  assert.equal(restored.state.match.showStreamChat, true);
  assert.equal(restored.state.match.showVictoryRecap, true);

  // Empty string resets accentColor back to default
  const reset = set(restored.state, 'accentColor', '');
  assert.equal(reset.match.accentColor, '#d9483b');

  // Template import syncs accentColor, showStreamChat and showVictoryRecap
  const fromTpl = sessionFromTemplate({
    format: 'custom-match-config-v1',
    title: 'Test Cup',
    stageName: 'Finals',
    bestOf: 9,
    accentColor: '#1d4ed8',
    showStreamChat: true,
    showVictoryRecap: true,
    teams: { a: { name: 'Red', roster: [] }, b: { name: 'Blue', roster: [] } },
    pool,
  });
  assert.equal(fromTpl.match.accentColor, '#1d4ed8');
  assert.equal(fromTpl.match.showStreamChat, true);
  assert.equal(fromTpl.match.showVictoryRecap, true);
});

test('custom logo handler validates uploads, updates session & Showcase brand, and supports delete', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'custom-logo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new SessionStore({ file: join(dir, 'session.json'), state: newCustomSession() });
  t.after(() => store.close());
  await store.save(store.state);

  const showcase = new ShowcaseStore(store, { websiteEnabled: false });
  await showcase.ready;
  assert.equal(showcase.snapshot().brand?.custom, true);
  assert.equal(showcase.snapshot().brand?.logoMode, 'text');
  assert.equal(showcase.snapshot().brand?.logoUrl, null);

  const handler = createCustomLogoHandler();
  const call = async (method, body = null, query = '') => {
    const req = {
      method,
      async *[Symbol.asyncIterator]() { if (body) yield body; },
    };
    let status = 0;
    let headers = {};
    let payload = Buffer.alloc(0);
    const res = {
      writeHead(code, hdrs = {}) { status = code; headers = hdrs; },
      end(chunk) { if (chunk) payload = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); },
    };
    const handled = await handler(req, res, new URL(`http://localhost/api/custom-logo${query}`), store);
    assert.equal(handled, true);
    return { status, headers, payload };
  };

  // Reject unsafe SVG with <script>
  const badSvg = await call('POST', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
  assert.equal(badSvg.status, 400);

  // Accept valid PNG signature
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const uploaded = await call('POST', pngBytes);
  assert.equal(uploaded.status, 200);
  assert.equal(store.state.match.logoMode, 'image');
  assert.ok(store.state.match.logoUpdatedAt);

  // Showcase snapshot reflects uploaded logo immediately
  const brand = showcase.snapshot().brand;
  assert.equal(brand?.logoMode, 'image');
  assert.match(brand?.logoUrl || '', /^\/api\/custom-logo\?v=/);

  // GET returns exact bytes with security headers
  const fetched = await call('GET', null, `?v=${store.state.match.logoUpdatedAt}`);
  assert.equal(fetched.status, 200);
  assert.equal(fetched.headers['Content-Type'], 'image/png');
  assert.deepEqual(fetched.payload, pngBytes);

  // next-match preserves tournament logo settings
  await store.command({ id: randomUUID(), version: store.state.version, type: 'next-match', payload: {} });
  assert.equal(store.state.match.logoMode, 'image');
  assert.ok(store.state.match.logoUpdatedAt);

  // DELETE removes file and falls back to text mode
  const deleted = await call('DELETE');
  assert.equal(deleted.status, 200);
  assert.equal(store.state.match.logoUpdatedAt, null);
  assert.equal(store.state.match.logoMode, 'text');
  assert.equal((await call('GET')).status, 404);
});

test('operatorNextStep omits EX hints when custom match has EX disabled', () => {
  const s = newCustomSession();
  const playingHint = operatorNextStep(s, 'playing', 'synced', true, 4, undefined, 3);
  assert.doesNotMatch(playingHint, /EX/);

  const withEx = set(s, 'exEnabled', true);
  const playingHintEx = operatorNextStep(withEx, 'playing', 'synced', true, 4, undefined, 3);
  assert.match(playingHintEx, /EX/);
});
