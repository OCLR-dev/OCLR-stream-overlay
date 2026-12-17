import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { newCustomSession, transition, targetOf, seriesOf, seriesComplete, isTiebreakerScore } from '../server/session/model.js';
import { SessionStore } from '../server/session/store.js';
import { ShowcaseStore } from '../server/showcase.js';
import { replayFixture } from './showcase-replay-fixture.js';
import { startCustomMatch } from '../server/custom-match.js';

const rule = 'ban ban-first\nban other-ban\nban ban-first\nban other-ban\nalternate pick-first';
const pool = [
  ...Array.from({ length: 15 }, (_, i) => ({ id: `m${i}`, mod: 'NM', label: `NM${i + 1}`, beatmapId: 810000 + i, title: `隔离测试谱面 ${i + 1}` })),
  { id: 'tb', mod: 'TB', label: 'TB1', beatmapId: 819999 },
];
const command = (s, type, payload = {}) => transition(s, { id: randomUUID(), version: s.version, type, payload });
const setting = (s, field, value) => command(s, 'setting', { field, value });
function setup() {
  let s = newCustomSession();
  s = setting(s, 'bestOf', 7);
  s = setting(s, 'stageName', '隔离测试 · 邀请赛');
  s = setting(s, 'pool', pool);
  s = command(s, 'set-bp-rule', { value: rule });
  s = command(s, 'set-roll', { a: null, b: null, winner: null, banFirst: 'b', pickFirst: 'a' });
  return s;
}
const sig = s => s.bpCursor?.current && [s.bpCursor.current.kind, s.bpCursor.current.team, s.bpCursor.current.slot ?? null];
const applyCurrent = (s, i) => {
  const cur = s.bpCursor?.current;
  assert.ok(cur, 'expected active bpCursor.current');
  return command(s, 'apply-pool-action', {
    entryId: `m${i}`,
    action: cur.kind,
    team: cur.team,
    ...(cur.kind === 'ban' ? { slot: cur.slot } : {}),
  });
};
function opening(s = setup()) {
  for (let i = 0; i < 4; i++) s = applyCurrent(s, i);
  return s;
}

test('an explicit custom cursor starts its first action and advances cleanly on map result', () => {
  let s = setting(newCustomSession(), 'bestOf', 7);
  s = setting(s, 'pool', pool);
  const before = s;
  s = command(s, 'set-bp-cursor', {
    mode: 'manual',
    current: { kind: 'pick', team: 'b', slot: null },
    queue: [{ kind: 'pick', team: 'a', slot: null }],
  });
  assert.deepEqual(sig(s), ['pick', 'b', null]);
  assert.equal(s.bpCursor.queue.length, 1);
  assert.equal(s.match.bpPreset, null);
  const undone = command(s, 'undo');
  assert.deepEqual(undone.bpCursor, before.bpCursor);
  s = applyCurrent(s, 0);
  assert.equal(s.activePick?.entryId, 'm0');
  assert.equal(s.bpCursor.current, null);
  s = command(s, 'record-map-result', { entryId: 'm0', winner: 'b' });
  assert.deepEqual(sig(s), ['pick', 'a', null]);
});

test('custom sessions wait for explicit BO and BP; Roll never installs OCLR order', () => {
  let s = newCustomSession();
  assert.equal(targetOf(s), null);
  assert.equal(seriesComplete(s), false);
  s = command(s, 'set-roll', { winner: null, banFirst: 'b', pickFirst: 'a' });
  assert.equal(s.bpCursor, null);
  s = setting(s, 'stageName', '决赛');
  assert.equal(targetOf(s), null);
  s = setting(s, 'bestOf', 5);
  assert.equal(targetOf(s), 3);
  assert.throws(() => setting(s, 'bestOf', 6), /奇数/);
  assert.throws(() => setting(s, 'bestOf', 33), /奇数/);
  assert.throws(() => command(s, 'set-stage', { stage: 'final' }), /阶段无效/);
  assert.throws(() => command(s, 'setup', {}), /禁止导入/);
  assert.throws(() => command(newCustomSession(), 'winner', { team: 'a' }), /尚未达到/);
});

test('non-OCLR opening has four consecutive Bans then alternating Picks; missing actors wait', () => {
  let s = command(newCustomSession(), 'set-bp-rule', { value: rule });
  assert.equal(s.bpCursor, null);
  s = setup();
  for (const [i, expected] of [['ban', 'b', 0], ['ban', 'a', 0], ['ban', 'b', 1], ['ban', 'a', 1]].entries()) {
    assert.deepEqual(sig(s), expected);
    s = applyCurrent(s, i);
  }
  for (let i = 4; i < 8; i++) {
    assert.deepEqual(sig(s), ['pick', i % 2 === 0 ? 'a' : 'b', null]);
    s = applyCurrent(s, i);
    assert.equal(s.bpCursor.current, null);
    assert.equal(s.activePick?.entryId, `m${i}`);
    s = command(s, 'record-map-result', { entryId: `m${i}`, winner: i % 2 === 0 ? 'a' : 'b' });
  }
  assert.deepEqual(seriesOf(s), { a: 2, b: 2 });
});

test('BP grammar validates and edits before start; started BP freezes rules and supports undo', () => {
  let s = setup();
  assert.throws(() => command(s, 'set-bp-rule', { value: 'pick winner' }), /第 1 行/);
  assert.throws(() => command(s, 'set-bp-rule', { value: 'alternate red\nban blue' }), /最后一行/);
  assert.throws(() => command(s, 'set-bp-rule', { value: 'ban red\nban red\nban red' }), /2 个 Ban 槽/);
  s = command(s, 'set-bp-rule', { value: 'pick red\nban blue\nalternate blue' });
  assert.deepEqual(sig(s), ['pick', 'a', null]);
  s = applyCurrent(s, 0);
  assert.throws(() => command(s, 'set-bp-rule', { value: rule }), /BP 已开始/);
  const queue = structuredClone(s.bpCursor.queue);
  s = command(s, 'set-roll', { winner: null, banFirst: 'a', pickFirst: 'b' });
  assert.deepEqual(s.bpCursor.queue, queue);
  s = command(s, 'undo');
  assert.equal(s.roll.banFirst, 'b');
  s = command(s, 'set-bp-cursor', { mode: 'manual', current: { kind: 'pick', team: 'b', slot: null } });
  assert.equal(s.bpCursor.mode, 'manual');
});

test('replay-last-map rolls back result, restores activePick and preserves BP cursor sequence', () => {
  let s = applyCurrent(opening(), 4);
  s = command(s, 'record-map-result', { entryId: 'm4', winner: 'a' });
  assert.deepEqual(seriesOf(s), { a: 1, b: 0 });
  assert.deepEqual(sig(s), ['pick', 'b', null]);
  s = command(s, 'replay-last-map');
  assert.deepEqual(seriesOf(s), { a: 0, b: 0 });
  assert.equal(s.activePick?.entryId, 'm4');
  assert.equal(s.activePick?.team, 'a');
  assert.equal(s.bpCursor.current, null);
  s = command(s, 'record-map-result', { entryId: 'm4', winner: 'b' });
  assert.deepEqual(seriesOf(s), { a: 0, b: 1 });
  assert.deepEqual(sig(s), ['pick', 'b', null]);
});

test('empty Ban and undo advance and restore custom BP cleanly', () => {
  let s = setup();
  const cursorBefore = structuredClone(s.bpCursor);
  s = command(s, 'skip-ban', { team: 'b', slot: 0, reason: '隔离测试空 Ban' });
  assert.equal(s.emptyBans.b[0], true);
  assert.equal(s.bpCursor.current.team, 'a');
  s = command(s, 'undo');
  assert.deepEqual(s.bpCursor, cursorBefore);
  assert.equal(s.emptyBans.b[0], false);
});

test('BO edits validate score and target independently; series end and TB stop ordinary Pick allocation', () => {
  let s = applyCurrent(opening(), 4);
  s = command(s, 'set-series', { a: 3, b: 0 });
  s = setting(s, 'stageName', '任意阶段名称');
  assert.equal(targetOf(s), 4);
  assert.throws(() => setting(s, 'bestOf', 3), /超出/);
  s = setting(s, 'bestOf', 5);
  assert.equal(seriesComplete(s), true);
  s = command(s, 'set-series', { a: 2, b: 2 });
  assert.equal(isTiebreakerScore(s), true);
  assert.throws(() => command(s, 'apply-pool-action', { entryId: 'tb', action: 'pick', team: 'a' }), /TB/);
  s = command(s, 'record-map-result', { entryId: 'tb', winner: 'a' });
  assert.deepEqual(seriesOf(s), { a: 3, b: 2 });
  assert.equal(seriesComplete(s), true);
});

test('configuration, progress and undo survive file reload; initialization remains custom and clears binding', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'custom-session-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.json');
  const store = new SessionStore({ file, state: opening() });
  t.after(() => store.close());
  await store.save(store.state);
  const restored = await SessionStore.open(file);
  t.after(() => restored.close());
  assert.deepEqual(restored.state, store.state);
  const s = command(restored.state, 'next-match');
  assert.equal(s.match.custom, true);
  assert.equal(s.match.bestOf, null);
  assert.equal(s.match.bpRule, '');
  assert.equal(s.auto.wsUrl, '');
  assert.deepEqual(command(s, 'undo').match, restored.state.match);
});

test('saved custom match and Showcase pools use mod order and numeric slots, including CA', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'custom-pool-order-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.json');
  const input = ['TB1', 'DT1', 'HR10', 'CA1', 'FM1', 'HR2', 'NM1', 'HD1'];
  const entries = input.map((label, i) => ({
    id: label, label, mod: label.slice(0, 2), beatmapId: 810000 + i,
  }));
  const expected = ['NM1', 'HD1', 'HR2', 'HR10', 'DT1', 'FM1', 'CA1', 'TB1'];
  const store = new SessionStore({ file, state: setting(newCustomSession(), 'pool', entries) });
  t.after(() => store.close());
  await store.save(store.state);
  const restored = await SessionStore.open(file);
  t.after(() => restored.close());
  assert.deepEqual(restored.snapshot().session.pool.map(entry => entry.label), expected);
  const showcase = new ShowcaseStore(restored, { websiteEnabled: false });
  await showcase.ready;
  const { poolToken, loadedPoolToken } = showcase.snapshot();
  const copied = await showcase.command({ type: 'use-loaded-pool', poolToken, loadedPoolToken });
  assert.deepEqual(copied.pool.map(entry => entry.label), expected);
  const manual = await showcase.command({
    type: 'pool-text',
    text: entries.map(({ label, beatmapId }) => `${label} ${beatmapId}`).join('\n'),
    poolToken: copied.poolToken,
  });
  assert.deepEqual(manual.pool, copied.pool);
});

async function until(fn, label) {
  const end = Date.now() + 5000;
  while (Date.now() < end) { if (fn()) return; await delay(30); }
  assert.fail(`timeout: ${label}`);
}

test('custom runtime uses real isolated WebSocket, blocks OCLR and preserves correction against old Ranking/reconnect', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'custom-live-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = await startCustomMatch({ port: 0, simulatorPort: 0, sessionFile: join(dir, 'session.json'), guard: false });
  t.after(() => app.stop());
  const { store, simulator } = app;
  const cmd = (type, payload) => store.command({ id: randomUUID(), version: store.state.version, type, payload });
  await cmd('setting', { field: 'bestOf', value: 7 });
  await cmd('setting', { field: 'pool', value: pool });
  await cmd('set-bp-rule', { value: rule });
  await cmd('set-roll', { winner: null, banFirst: 'b', pickFirst: 'a' });
  await cmd('auto', { bp: true, scenes: true, results: true, wsUrl: simulator.wsUrl });
  await until(() => store.live.tosu.status === 'live', 'connected');
  await delay(150);
  assert.equal(store.state.auto.left, 'TEST ROOM RED');
  assert.equal(store.state.auto.right, 'TEST ROOM BLUE');
  assert.equal((await fetch(`${app.appUrl}/api/oclr/tournaments`)).status, 403);
  const api = app.appUrl + '/api/showcase';
  const prior = await fetch(api).then(response => response.json());
  assert.equal(prior.websiteEnabled, false);
  assert.equal((await fetch(api + '/website')).status, 403);
  const state = structuredClone(store.state);
  const headers = { Origin: app.appUrl, 'Content-Type': 'application/json' };
  const blocked = await fetch(api, { method: 'POST', headers, body: JSON.stringify({ type: 'import-website', poolToken: prior.poolToken }) });
  assert.equal(blocked.status, 403);
  const recorded = await fetch(api, {
    method: 'POST',
    headers,
    body: JSON.stringify({ type: 'pool-text', text: 'NM1 810000 Local map', poolToken: prior.poolToken }),
  });
  assert.equal(recorded.status, 200);
  const { poolToken } = await recorded.json();
  const file = await fetch(api + '/replays/file?' + new URLSearchParams({ poolToken, slotId: 'NM1', filename: 'test.osr' }), {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/octet-stream' },
    body: replayFixture(),
  });
  assert.equal(file.status, 200);
  const list = await file.json();
  assert.equal(list.status, 'local');
  assert.equal(list.rows[0].options[0].filename, 'test.osr');
  assert.equal(list.rows[0].selectedId, list.rows[0].options[0].id);
  assert.deepEqual(store.state, state);

  assert.equal((await fetch(`${app.appUrl}/.local/custom-match/session.json`)).status, 404);
  for (let i = 0; i < 5; i++) {
    simulator.set({ mapId: 810000 + i, ipcState: 1 });
    await until(() => {
      if (i < 4) {
        const banCount = [...store.state.bans.a, ...store.state.bans.b].filter(Boolean).length;
        return banCount === i + 1;
      }
      return store.state.activePick?.entryId === 'm4';
    }, `BP ${i}`);
  }
  // In Schema v3, changing map in lobby before Playing auto-replaces the unstarted activePick!
  simulator.set({ mapId: 810005 });
  await until(() => store.state.activePick?.entryId === 'm5', 'lobby replace Pick m4 -> m5');
  simulator.set({ ipcState: 3 });
  await until(() => store.state.activePick?.started === true, 'Playing');
  simulator.set({ ipcState: 4, left: 100, right: 50 });
  await until(() => store.state.mapResults.length === 1, 'Ranking auto-award');
  assert.deepEqual(seriesOf(store.state), { a: 1, b: 0 });

  const resultId = store.state.mapResults[0].id;
  await cmd('delete-map-result', { id: resultId });
  await delay(550);
  assert.deepEqual(seriesOf(store.state), { a: 0, b: 0 });
  await cmd('record-map-result', { entryId: 'm5', winner: 'b' });
  await delay(500);
  assert.deepEqual(seriesOf(store.state), { a: 0, b: 1 });

  const wrongUrl = 'ws://127.0.0.1:1/websocket/v2';
  await cmd('auto', { ...store.state.auto, wsUrl: wrongUrl });
  await until(() => store.live.tosu.status !== 'live', 'disconnect');
  assert.equal(store.state.auto.bp, true);
  await cmd('auto', { ...store.state.auto, wsUrl: simulator.wsUrl });
  await until(() => store.live.tosu.status === 'live', 'reconnect');
  await delay(500);
  assert.deepEqual(seriesOf(store.state), { a: 0, b: 1 });
});

test('custom launcher rejects any existing non-custom session without replacing it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'custom-refuse-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.json');
  const original = new SessionStore({ file });
  t.after(() => original.close());
  await original.save(original.state);
  await assert.rejects(startCustomMatch({ port: 0, sessionFile: file, guard: false }), /拒绝打开/);
  const reopened = await SessionStore.open(file);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.state, original.state);
});

test('queued frames and status from a replaced WebSocket cannot contaminate the new source', async t => {
  const store = new SessionStore({ state: setup() });
  t.after(() => store.close());
  store.sourceToken = 2;
  await store.sourceStatus('connecting', 2);
  const before = structuredClone(store.live);
  await store.frame({ beatmap: { id: 810000 } }, Date.now(), 1);
  await store.sourceStatus('disconnected', 1);
  assert.deepEqual(store.live, before);
  assert.deepEqual(store.state.bans, { a: [null, null], b: [null, null] });
});

test('explicit BO1 can play one ordinary configured Pick without guessing an initial TB', () => {
  let s = newCustomSession();
  s = setting(s, 'bestOf', 1);
  s = setting(s, 'pool', pool);
  s = command(s, 'set-bp-rule', { value: 'pick red' });
  assert.deepEqual(sig(s), ['pick', 'a', null]);
  s = applyCurrent(s, 0);
  s = command(s, 'record-map-result', { entryId: 'm0', winner: 'a' });
  assert.equal(seriesComplete(s), true);
  assert.equal(s.bpCursor.current, null);
});
