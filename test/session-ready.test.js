import test from 'node:test';
import assert from 'node:assert/strict';
import { newSession, transition } from '../server/session/model.js';

const ready = (state, team, value) => transition(state, {
  id: `ready-${state.version}`,
  version: state.version,
  type: 'ready',
  payload: { team, ready: value },
});

test('ready updates team readiness directly without legacy arrival fields', () => {
  const initial = newSession();
  assert.equal(Object.hasOwn(initial, 'arrived'), false);
  const next = ready(initial, 'a', true);
  assert.equal(next.ready.a, true);
  assert.equal(next.ready.b, false);
  const cleared = ready(next, 'a', false);
  assert.equal(cleared.ready.a, false);
  assert.deepEqual(initial.ready, { a: false, b: false });
});

test('ready validates team and boolean flag', () => {
  const initial = newSession();
  assert.throws(() => ready(initial, 'other', true), /就绪队伍无效/);
  for (const invalid of [undefined, null, 1, 'false']) {
    assert.throws(() => ready(initial, 'a', invalid), /就绪状态无效/);
  }
});
