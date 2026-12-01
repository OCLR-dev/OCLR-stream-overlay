import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, ref } from 'vue';
import { scoreDifference } from '../ui/scoreDifference.ts';
import { useScoreDifferenceLabel } from '../ui/useScoreDifferenceLabel.ts';

function setup(t: TestContext, initial = 50_000) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const difference = ref(scoreDifference(String(Math.max(initial, 0)), String(Math.max(-initial, 0))));
  const enabled = ref(true);
  const scope = effectScope();
  const labels = scope.run(() => ({
    left: useScoreDifferenceLabel('left', () => difference.value, () => enabled.value),
    right: useScoreDifferenceLabel('right', () => difference.value, () => enabled.value)
  }))!;
  t.after(() => scope.stop());
  return {
    ...labels, enabled, scope,
    tick: (ms: number) => t.mock.timers.tick(ms),
    update: (delta: number | null) => {
      difference.value = delta === null ? { delta: null, scale: 0 }
        : scoreDifference(String(Math.max(delta, 0)), String(Math.max(-delta, 0)));
    }
  };
}

test('two label instances confirm only their own side and maintain separate presentation objects', t => {
  const h = setup(t);
  assert.notEqual(h.left.displayed, h.right.displayed);
  h.tick(499);
  assert.equal(h.left.visible.value, false);
  assert.equal(h.right.visible.value, false);
  h.tick(1);
  assert.equal(h.left.visible.value, true);
  assert.equal(h.right.visible.value, false);
  assert.deepEqual(h.left.displayed.value, scoreDifference('50000', '0'));
});

test('reversal freezes outgoing number and endpoint while the other label confirms independently', t => {
  const h = setup(t);
  h.tick(500);
  h.update(75_000);
  const outgoing = { ...h.left.displayed.value };
  h.update(-20_000);
  assert.equal(h.left.visible.value, false);
  assert.equal(h.right.visible.value, false);
  assert.deepEqual(h.left.displayed.value, outgoing);
  h.tick(50); // Still inside the outgoing 100ms fade.
  h.update(-40_000);
  assert.deepEqual(h.left.displayed.value, outgoing, 'opposite scores cannot move or rewrite the fading label');
  h.tick(449);
  assert.equal(h.right.visible.value, false);
  h.tick(1);
  assert.equal(h.right.visible.value, true);
  assert.deepEqual(h.right.displayed.value, scoreDifference('0', '40000'));
  assert.deepEqual(h.left.displayed.value, outgoing);
});

test('a rapid return during fade keeps the outgoing snapshot until a fresh 500ms is confirmed', t => {
  const h = setup(t);
  h.tick(500);
  const outgoing = { ...h.left.displayed.value };
  h.update(-1);
  h.tick(40);
  h.update(10_000);
  assert.equal(h.left.visible.value, false);
  assert.deepEqual(h.left.displayed.value, outgoing);
  h.tick(499);
  assert.equal(h.left.visible.value, false);
  assert.equal(h.right.visible.value, false, 'the abandoned opposite timer was cancelled');
  assert.deepEqual(h.left.displayed.value, outgoing);
  h.tick(1);
  assert.equal(h.left.visible.value, true);
  assert.deepEqual(h.left.displayed.value, scoreDifference('10000', '0'));
});

test('repeated crossings reset each independent timer; only the final stable side appears', t => {
  const h = setup(t);
  for (const delta of [-100, 100, -100, 100, -100]) {
    h.tick(400);
    h.update(delta);
    assert.equal(h.left.visible.value, false);
    assert.equal(h.right.visible.value, false);
  }
  h.tick(499);
  assert.equal(h.right.visible.value, false);
  h.tick(1);
  assert.equal(h.right.visible.value, true);
  assert.equal(h.left.visible.value, false);
});

test('same-side scoring stays live without restarting either confirmation or the active fade', t => {
  const h = setup(t, -50_000);
  h.tick(350);
  h.update(-60_000);
  h.tick(150);
  assert.equal(h.right.visible.value, true);
  assert.deepEqual(h.right.displayed.value, scoreDifference('0', '60000'));
  h.update(-100_000);
  assert.equal(h.right.visible.value, true);
  assert.deepEqual(h.right.displayed.value, scoreDifference('0', '100000'));
});

for (const cleared of [0, null]) {
  test(`${cleared === null ? 'unknown' : 'tied'} scores hide both labels without overwriting the fading snapshot`, t => {
    const h = setup(t, -10_000);
    h.tick(500);
    const outgoing = { ...h.right.displayed.value };
    h.update(cleared);
    assert.equal(h.left.visible.value, false);
    assert.equal(h.right.visible.value, false);
    h.tick(2000);
    assert.deepEqual(h.right.displayed.value, outgoing);
    h.update(-1);
    h.tick(499);
    assert.equal(h.right.visible.value, false);
    h.tick(1);
    assert.equal(h.right.visible.value, true);
  });
}

test('scene changes and disposal cancel independent pending timers', t => {
  const h = setup(t);
  h.tick(400);
  h.enabled.value = false;
  h.tick(2000);
  assert.equal(h.left.visible.value, false);
  h.enabled.value = true;
  h.tick(499);
  assert.equal(h.left.visible.value, false);
  h.tick(1);
  assert.equal(h.left.visible.value, true);
  h.update(-10_000);
  h.scope.stop();
  h.tick(500);
  assert.equal(h.left.visible.value, false);
  assert.equal(h.right.visible.value, false);
});
