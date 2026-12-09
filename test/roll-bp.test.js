import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newSession, seriesOf, transition } from '../server/session/model.js';
import { SessionStore } from '../server/session/store.js';

const pool = [
  ...Array.from({ length: 24 }, (_, i) => ({ id: `m${i}`, label: `NM${i + 1}`, mod: 'NM', beatmapId: 810000 + i })),
  { id: 'tb', label: 'TB1', mod: 'TB', beatmapId: 819999 },
];

const cmd = (s, type, payload = {}) => transition(s, { id: randomUUID(), version: s.version, type, payload });
const roll = (banFirst = 'a', pickFirst = 'b') => ({ a: 90, b: 50, winner: 'a', banFirst, pickFirst });
const setup = () => cmd(newSession(), 'setup', {
  title: '隔离 BP 回归 · 合成数据',
  stage: 'group',
  mode: '4v4',
  source: '4x3',
  teams: { a: { name: '红队', roster: [] }, b: { name: '蓝队', roster: [] } },
  pool,
});

const exhibitionSetup = (series = { type: 'first_to', wins: 3 }) => cmd(newSession(), 'import-streaming', {
  title: '隔离表演赛回归 · 合成数据',
  stage: 'exhibition',
  mode: '2v2',
  source: '4x3',
  teams: { a: { name: '红队', roster: [] }, b: { name: '蓝队', roster: [] } },
  pool,
  exhibition: { roundName: '隔离回归', series, autoResults: true, tiedMapPolicy: 'count_as_draw' },
});

function harness(t, state = cmd(setup(), 'set-roll', roll())) {
  const store = new SessionStore({ state });
  t.after(() => store.close());
  let now = 0;
  return {
    store,
    get s() { return store.state; },
    cmd(type, payload = {}) { return store.command({ id: randomUUID(), version: store.state.version, type, payload }); },
    async bind() { await this.cmd('auto', { ...this.s.auto, profile: 'stable-tourney', left: 'Red room', right: 'Blue room' }); },
    frame(map = 899999, ipcState = 1, totals = { left: null, right: null }) {
      now += 500;
      return store.frame({
        beatmap: { id: map },
        tourney: {
          ipcState,
          teams: { left: 'Red room', right: 'Blue room' },
          totalScore: totals,
          players: [{ side: 'left', osuId: 1, score: totals.left }, { side: 'right', osuId: 2, score: totals.right }],
        },
      }, now);
    },
    async change(i, ipc = 1) { await this.frame(810000 + i, ipc); await this.frame(810000 + i, ipc); },
    async playAndReturn(i, totals = { left: null, right: null }) {
      await this.frame(810000 + i, 3);
      await this.frame(810000 + i, 4, totals);
      await this.frame(810000 + i, 4, totals);
      await this.frame(810000 + i, 1);
    },
  };
}

const sig = a => a && [a.kind, a.team, a.kind === 'ban' ? a.slot : a.ordinal];

for (const banFirst of ['a', 'b']) {
  for (const pickFirst of ['a', 'b']) {
    test(`Roll ${banFirst} Ban first / ${pickFirst} Pick first drives complete S11 interleaved order`, async t => {
      const other = side => (side === 'a' ? 'b' : 'a');
      const h = harness(t, cmd(setup(), 'set-roll', roll(banFirst, pickFirst)));
      await h.bind();
      await h.frame();
      const expected = [
        ['ban', banFirst, 0],
        ['ban', other(banFirst), 0],
        ['pick', pickFirst, 1],
        ['pick', other(pickFirst), 1],
        ['ban', banFirst, 1],
        ['ban', other(banFirst), 1],
        ['pick', pickFirst, 2],
        ['pick', other(pickFirst), 2],
        ['pick', pickFirst, 3],
        ['pick', other(pickFirst), 3],
      ];
      for (const [i, action] of expected.entries()) {
        assert.deepEqual(sig(h.s.bpCursor.current), action);
        await h.change(i);
        if (action[0] === 'pick') {
          assert.equal(h.s.bpCursor.current, null);
          assert.equal(h.s.activePick.entryId, `m${i}`);
          assert.equal(h.s.activePick.team, action[1]);
          await h.playAndReturn(i);
        }
      }
      assert.deepEqual(seriesOf(h.s), { a: 0, b: 0 }, 'unrecorded results never block BP progression');
    });
  }
}

test('exhibition Roll creates alternating Pick-only bpCursor without Bans', async t => {
  const h = harness(t, cmd(exhibitionSetup(), 'set-roll', { ...roll(), banFirst: null }));
  await h.bind();
  await h.frame();
  assert.deepEqual(sig(h.s.bpCursor.current), ['pick', 'b', 1]);
  for (let i = 0; i < 4; i++) {
    assert.equal(h.s.bpCursor.current.kind, 'pick');
    assert.equal(h.s.bpCursor.current.team, i % 2 ? 'a' : 'b');
    await h.change(i);
    await h.playAndReturn(i);
  }
  assert.deepEqual(h.s.bans, { a: [null, null], b: [null, null] });
});

test('Roll requires both choices for regular match, updates winner on score edit, and never overrides manual bpCursor', () => {
  let s = cmd(setup(), 'set-roll', { ...roll(), pickFirst: null });
  assert.equal(s.bpCursor, null);
  s = cmd(s, 'set-roll', roll('b', 'b'));
  assert.deepEqual(sig(s.bpCursor.current), ['ban', 'b', 0]);

  // Score edits recalculate roll.winner without changing pickFirst/banFirst
  for (const [b, winner] of [[95, 'b'], [90, null], [null, null], [0, 'a']]) {
    s = cmd(s, 'set-roll', { b });
    assert.equal(s.roll.winner, winner);
    assert.equal(s.roll.banFirst, 'b');
    assert.equal(s.roll.pickFirst, 'b');
  }

  // Manual bpCursor is never overwritten by subsequent Roll edits
  s = cmd(s, 'set-bp-cursor', { mode: 'manual', current: { kind: 'pick', team: 'a' }, queue: [] });
  s = cmd(s, 'set-roll', roll('a', 'b'));
  assert.equal(s.bpCursor.mode, 'manual');
  assert.equal(s.bpCursor.current.team, 'a');
});

test('confirming exhibition first Pick consumes an already selected Ready map after fresh debounce', async t => {
  const h = harness(t, exhibitionSetup());
  await h.frame(810000);
  await h.frame(810000);
  await h.cmd('set-roll', { pickFirst: 'a' });
  assert.equal(h.s.bpCursor.current.kind, 'pick');
  await h.frame(810000);
  assert.equal(h.s.activePick, null, 'Roll alone never consumes a stale snapshot immediately');
  await h.frame(810000);
  assert.equal(h.s.activePick.entryId, 'm0');
  assert.equal(h.s.activePick.team, 'a');
});

test('restore and reconnect never replay an old Ban or Ranking', async t => {
  const h = harness(t);
  await h.bind();
  await h.frame();
  await h.change(0);
  assert.equal(h.s.bans.a[0], 'm0');

  const dir = await mkdtemp(join(tmpdir(), 'oclr-roll-bp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const persisted = new SessionStore({ state: h.s, file: join(dir, 'session.json') });
  t.after(() => persisted.close());
  await persisted.save(h.s);
  const restored = await SessionStore.open(persisted.file);
  t.after(() => restored.close());
  const copy = harness(t, restored.state);
  await copy.frame(810000, 4);
  await copy.frame(810000, 4);
  assert.equal(copy.s.bans.b[0], null);
  await copy.change(2);
  assert.equal(copy.s.bans.b[0], 'm2');
});
