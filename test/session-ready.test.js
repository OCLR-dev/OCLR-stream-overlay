import test from 'node:test';
import assert from 'node:assert/strict';
import { newCustomSession, transition } from '../server/session/model.js';

const ready = (state, team, value) => transition(state, {
  id: `ready-${state.version}`, version: state.version, type: 'ready', payload: { team, ready: value },
});

test('ready updates team readiness directly without requiring or changing arrival', () => {
  const initial = newCustomSession();
  const next = ready(initial, 'a', true);
  assert.equal(next.ready.a, true);
  assert.equal(next.ready.b, false);
  assert.deepEqual(next.arrived, { a: false, b: false });
  const cleared = ready(next, 'a', false);
  assert.equal(cleared.ready.a, false);
  assert.deepEqual(cleared.arrived, { a: false, b: false });
  assert.deepEqual(initial.ready, { a: false, b: false });
});

test('ready validates the team and leaves an existing arrived flag unchanged', () => {
  const initial = newCustomSession();
  const arrived = transition(initial, { id: 'arrival', version: initial.version, type: 'arrival', payload: { team: 'b', arrived: true, ready: false } });
  assert.deepEqual(ready(arrived, 'b', true).arrived, { a: false, b: true });
  assert.throws(() => ready(initial, 'other', true), /就绪队伍无效/);
  for (const invalid of [undefined, null, 1, 'false']) assert.throws(() => ready(initial, 'a', invalid), /就绪状态无效/);
});
