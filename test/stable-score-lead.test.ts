import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, ref } from 'vue';
import { useStableScoreLead } from '../ui/useStableScoreLead.ts';

function setup(t: TestContext, initial: number | null = 100) {
  const delta = ref<number | null>(initial);
  const enabled = ref(true);
  const scope = effectScope();
  const visible = scope.run(() => useStableScoreLead(() => delta.value, () => enabled.value))!;
  t.after(() => scope.stop());
  return { delta, enabled, scope, visible };
}

test('an existing advantage is visible immediately without a confirmation timer', t => {
  t.mock.method(globalThis, 'setTimeout', () => { throw new Error('lead visibility must not schedule a timer'); });
  const h = setup(t);
  assert.equal(h.visible.value, true);
  h.delta.value = -100;
  assert.equal(h.visible.value, true);
});

test('same-side live score updates keep the label visible', t => {
  const h = setup(t);
  for (const delta of [200, 1, 250_000]) {
    h.delta.value = delta;
    assert.equal(h.visible.value, true);
  }
});

test('every crossing is available immediately, including a rapid return to the original side', t => {
  const h = setup(t);
  for (const delta of [-100, 100, -50, 50]) {
    h.delta.value = delta;
    assert.equal(h.visible.value, true);
  }
});

test('ties and unknown scores hide immediately; a new advantage shows immediately', t => {
  const h = setup(t);
  for (const cleared of [0, null]) {
    h.delta.value = cleared;
    assert.equal(h.visible.value, false);
    h.delta.value = 100;
    assert.equal(h.visible.value, true);
  }
});

test('leaving Playing hides scores; returning shows the current advantage immediately', t => {
  const h = setup(t);
  h.enabled.value = false;
  assert.equal(h.visible.value, false);
  h.delta.value = -100;
  assert.equal(h.visible.value, false);
  h.enabled.value = true;
  assert.equal(h.visible.value, true);
});

test('component disposal stops visibility updates', t => {
  const h = setup(t, 0);
  h.scope.stop();
  h.delta.value = 100;
  assert.equal(h.visible.value, false);
});

for (const initial of [0, null]) {
  test(`an initial ${initial === null ? 'unknown score' : 'tie'} stays hidden until an advantage arrives`, t => {
    const h = setup(t, initial);
    assert.equal(h.visible.value, false);
    h.delta.value = -1;
    assert.equal(h.visible.value, true);
  });
}
