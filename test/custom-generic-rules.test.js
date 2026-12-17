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

test('OBS captureTransform and modeSlots match broadcast.css 1920x1080 cutouts for 1v1–4v4', () => {
  assert.deepEqual(modeSlots(1), ['A1', 'B1']);
  assert.deepEqual(modeSlots(2), ['A1', 'A2', 'B1', 'B2']);
  assert.deepEqual(modeSlots(3), ['A1', 'A2', 'A3', 'B1', 'B2', 'B3']);
  assert.deepEqual(modeSlots(4), ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4']);

  // 1v1 4x3: A1 at (240, 360), B1 at (1200, 360)
  assert.equal(captureTransform('A1', '4x3', 1).positionX, 240);
  assert.equal(captureTransform('A1', '4x3', 1).positionY, 360);
  assert.equal(captureTransform('B1', '4x3', 1).positionX, 1200);
  assert.equal(captureTransform('B1', '16x9', 1).positionY, 405);

  // 2v2 4x3: A1 (0,360), A2 (480,360), B1 (960,360), B2 (1440,360)
  assert.equal(captureTransform('A1', '4x3', 2).positionX, 0);
  assert.equal(captureTransform('A2', '4x3', 2).positionX, 480);
  assert.equal(captureTransform('A2', '4x3', 2).positionY, 360);
  assert.equal(captureTransform('B2', '16x9', 2).positionY, 405);

  // 3v3 4x3: A3 centered at (240, 540), B3 centered at (1200, 540)
  assert.equal(captureTransform('A3', '4x3', 3).positionX, 240);
  assert.equal(captureTransform('A3', '4x3', 3).positionY, 540);
  assert.equal(captureTransform('B3', '4x3', 3).positionX, 1200);
  // Boolean legacy arg still maps true -> 3, false -> 4
  assert.equal(captureTransform('A3', '4x3', true).positionX, 240);
  assert.equal(captureTransform('A3', '4x3', false).positionX, 0);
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
