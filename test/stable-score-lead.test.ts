import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, ref } from 'vue';
import { useStableScoreLead } from '../ui/useStableScoreLead.ts';

function setup(t: TestContext, initial: number | null = 100) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const delta = ref<number | null>(initial);
  const enabled = ref(true);
  const scope = effectScope();
  const visible = scope.run(() => useStableScoreLead(() => delta.value, () => enabled.value))!;
  t.after(() => scope.stop());
  return { delta, enabled, scope, visible, tick: (ms: number) => t.mock.timers.tick(ms) };
}

test('a new advantage is hidden until the same side has led for 500ms', t => {
  const h = setup(t);
  assert.equal(h.visible.value, false);
  h.tick(499);
  assert.equal(h.visible.value, false);
  h.tick(1);
  assert.equal(h.visible.value, true);
});

test('same-side live score updates neither restart the wait nor hide a confirmed label', t => {
  const h = setup(t);
  h.tick(300);
  h.delta.value = 200;
  h.tick(199);
  assert.equal(h.visible.value, false);
  h.delta.value = 1;
  h.tick(1);
  assert.equal(h.visible.value, true);
  h.delta.value = 250_000;
  h.tick(100);
  assert.equal(h.visible.value, true);
  assert.equal(h.delta.value, 250_000, 'the displayed difference can use the latest live score');
});

test('every crossing within 500ms cancels the old deadline, including a return to the original side', t => {
  const h = setup(t);
  for (const delta of [-100, 100, -100, 100]) {
    h.tick(400);
    h.delta.value = delta;
    assert.equal(h.visible.value, false);
  }
  h.tick(499);
  assert.equal(h.visible.value, false, 'no stale timer can confirm a short-lived advantage');
  h.tick(1);
  assert.equal(h.visible.value, true);
});

test('a confirmed label hides immediately on reversal and waits a fresh 500ms for either side', t => {
  const h = setup(t);
  h.tick(500);
  for (const delta of [-50, 50]) {
    h.delta.value = delta;
    assert.equal(h.visible.value, false);
    h.tick(499);
    assert.equal(h.visible.value, false);
    h.tick(1);
    assert.equal(h.visible.value, true);
  }
});

test('ties and unknown scores cancel both pending and confirmed advantages', t => {
  const h = setup(t);
  for (const cleared of [0, null]) {
    h.tick(250);
    h.delta.value = cleared;
    h.tick(2000);
    assert.equal(h.visible.value, false);
    h.delta.value = 100;
    h.tick(499);
    assert.equal(h.visible.value, false);
    h.tick(1);
    assert.equal(h.visible.value, true);
    h.delta.value = cleared;
    assert.equal(h.visible.value, false);
    h.delta.value = 100;
  }
});

test('leaving Playing or hiding scores cancels the timer; returning starts a new confirmation', t => {
  const h = setup(t);
  h.tick(400);
  h.enabled.value = false;
  h.tick(2000);
  assert.equal(h.visible.value, false);
  h.enabled.value = true;
  h.tick(499);
  assert.equal(h.visible.value, false);
  h.tick(1);
  assert.equal(h.visible.value, true);
  h.enabled.value = false;
  assert.equal(h.visible.value, false);
});

test('component disposal cancels a pending label confirmation', t => {
  const h = setup(t);
  h.tick(250);
  h.scope.stop();
  h.tick(500);
  assert.equal(h.visible.value, false);
});

for (const initial of [0, null]) {
  test(`an initial ${initial === null ? 'unknown score' : 'tie'} never starts a confirmation`, t => {
    const h = setup(t, initial);
    h.tick(5000);
    assert.equal(h.visible.value, false);
    h.delta.value = -1;
    h.tick(499);
    assert.equal(h.visible.value, false);
    h.tick(1);
    assert.equal(h.visible.value, true);
  });
}
