import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../server/session/store.js';

const command = (store, type = 'display', payload = { scene: 'roll' }) =>
  store.command({ id: crypto.randomUUID(), version: store.state.version, type, payload });

test('snapshot sequence is strictly increasing per Store, isolated from other Stores and persistence', async t => {
  const one = new SessionStore(); t.after(() => one.close());
  const first = one.snapshot();
  const two = new SessionStore({ state: structuredClone(one.state) }); t.after(() => two.close());
  const secondStore = two.snapshot();
  assert.match(first.snapshotOrder.epoch, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
  assert.notEqual(first.snapshotOrder.epoch, secondStore.snapshotOrder.epoch);
  assert.equal(first.snapshotOrder.seq, 1); assert.equal(secondStore.snapshotOrder.seq, 1);
  const next = one.snapshot();
  assert.equal(next.snapshotOrder.epoch, first.snapshotOrder.epoch);
  assert.equal(next.snapshotOrder.seq, 2);
  assert.equal(two.snapshot().snapshotOrder.seq, 2);
  assert.equal(one.state.snapshotOrder, undefined);
  const restored = new SessionStore({ state: structuredClone(one.state) }); t.after(() => restored.close());
  assert.notEqual(restored.snapshot().snapshotOrder.epoch, first.snapshotOrder.epoch);
  assert.equal(restored.snapshot().snapshotOrder.seq, 2);
  await command(one);
  assert.equal(one.snapshot().snapshotOrder.epoch, first.snapshotOrder.epoch);
  assert.equal(two.snapshot().snapshotOrder.seq, 3);
});

test('same-millisecond live-only snapshots advance seq without changing session.version or timestamp', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const store = new SessionStore(); t.after(() => store.close());
  const snapshots = [];
  const unsubscribe = store.subscribe(value => snapshots.push(value)); t.after(unsubscribe);
  const frame = message => ({
    beatmap: { id: null },
    tourney: { ipcState: 1, teams: { left: null, right: null }, players: [], totalScore: { left: null, right: null }, chat: [{ name: 'Player', message }] },
  });
  await store.frame(frame('first'));
  await store.frame(frame('second'));
  assert.equal(snapshots.length, 3);
  const [initial, first, second] = snapshots;
  assert.deepEqual(snapshots.map(value => value.snapshotOrder.seq), [1, 2, 4]);
  assert.equal(first.snapshotOrder.epoch, second.snapshotOrder.epoch);
  assert.equal(first.session.version, initial.session.version);
  assert.equal(second.session.version, initial.session.version);
  assert.equal(first.live.tosu.updatedAt, second.live.tosu.updatedAt);
  assert.equal(first.live.tosu.data.tourney.chat[0].message, 'first');
  assert.equal(second.live.tosu.data.tourney.chat[0].message, 'second');
  first.snapshotOrder.seq = -100;
  assert.equal(store.snapshot().snapshotOrder.seq, 6, 'returned metadata cannot mutate the counter');
});

test('published and command response snapshots share one total sequence', async t => {
  const store = new SessionStore(); t.after(() => store.close());
  const snapshots = [];
  const unsubscribe = store.subscribe(value => snapshots.push(value)); t.after(unsubscribe);
  const response = await command(store);
  assert.deepEqual(snapshots.map(value => value.snapshotOrder.seq), [1, 2]);
  assert.equal(response.snapshotOrder.seq, 3);
  assert.equal(response.session.version, snapshots[1].session.version);
  assert.equal(response.snapshotOrder.epoch, snapshots[1].snapshotOrder.epoch);
  assert.equal(store.snapshot().snapshotOrder.seq, 4);
});
