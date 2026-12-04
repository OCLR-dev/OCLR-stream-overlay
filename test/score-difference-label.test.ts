import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { effectScope, ref } from 'vue';
import { scoreDifference } from '../ui/scoreDifference.ts';
import { useScoreDifferenceLabel } from '../ui/useScoreDifferenceLabel.ts';

function setup(t: TestContext, initial = 50_000) {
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
    update: (delta: number | null) => {
      difference.value = delta === null ? { delta: null, scale: 0 }
        : scoreDifference(String(Math.max(delta, 0)), String(Math.max(-delta, 0)));
    }
  };
}

test('two label instances immediately show only their own side and maintain separate presentation objects', t => {
  const h = setup(t);
  assert.notEqual(h.left.displayed, h.right.displayed);
  assert.equal(h.left.visible.value, true);
  assert.equal(h.right.visible.value, false);
  assert.deepEqual(h.left.displayed.value, scoreDifference('50000', '0'));
});

test('reversal freezes the outgoing number and endpoint while the other label appears immediately', t => {
  const h = setup(t);
  h.update(75_000);
  const outgoing = { ...h.left.displayed.value };
  h.update(-20_000);
  assert.equal(h.left.visible.value, false);
  assert.equal(h.right.visible.value, true);
  assert.deepEqual(h.right.displayed.value, scoreDifference('0', '20000'));
  assert.deepEqual(h.left.displayed.value, outgoing);
  h.update(-40_000);
  assert.deepEqual(h.left.displayed.value, outgoing, 'opposite scores cannot move or rewrite the fading label');
  assert.deepEqual(h.right.displayed.value, scoreDifference('0', '40000'));
});

test('a rapid return during fade immediately restores the returning side with its latest score', t => {
  const h = setup(t);
  h.update(-1);
  const outgoing = { ...h.right.displayed.value };
  h.update(10_000);
  assert.equal(h.left.visible.value, true);
  assert.equal(h.right.visible.value, false);
  assert.deepEqual(h.left.displayed.value, scoreDifference('10000', '0'));
  assert.deepEqual(h.right.displayed.value, outgoing);
});

test('repeated crossings immediately switch the visible side without waiting for a stable lead', t => {
  const h = setup(t);
  for (const delta of [-100, 100, -100, 100, -100]) {
    h.update(delta);
    assert.equal(h.left.visible.value, delta > 0);
    assert.equal(h.right.visible.value, delta < 0);
    const active = delta > 0 ? h.left : h.right;
    assert.equal(active.displayed.value.delta, delta);
  }
});

test('same-side scoring stays live without hiding the label or restarting its fade', t => {
  const h = setup(t, -50_000);
  for (const delta of [-60_000, -100_000]) {
    h.update(delta);
    assert.equal(h.right.visible.value, true);
    assert.deepEqual(h.right.displayed.value, scoreDifference('0', String(-delta)));
  }
});

for (const cleared of [0, null]) {
  test(`${cleared === null ? 'unknown' : 'tied'} scores hide both labels without overwriting the fading snapshot`, t => {
    const h = setup(t, -10_000);
    const outgoing = { ...h.right.displayed.value };
    h.update(cleared);
    assert.equal(h.left.visible.value, false);
    assert.equal(h.right.visible.value, false);
    assert.deepEqual(h.right.displayed.value, outgoing);
    h.update(-1);
    assert.equal(h.right.visible.value, true);
    assert.deepEqual(h.right.displayed.value, scoreDifference('0', '1'));
  });
}

test('scene changes hide both labels and returning immediately shows the current side', t => {
  const h = setup(t);
  h.enabled.value = false;
  h.update(-10_000);
  assert.equal(h.left.visible.value, false);
  assert.equal(h.right.visible.value, false);
  h.enabled.value = true;
  assert.equal(h.left.visible.value, false);
  assert.equal(h.right.visible.value, true);
  assert.deepEqual(h.right.displayed.value, scoreDifference('0', '10000'));
});

test('difference numbers reuse the header counter and shared lifecycle without animating hidden labels', () => {
  const component = readFileSync(new URL('../ui/components/ScoreDifferenceLabel.vue', import.meta.url), 'utf8');
  const arena = readFileSync(new URL('../ui/components/ArenaScene.vue', import.meta.url), 'utf8');
  const header = readFileSync(new URL('../ui/components/BroadcastHeader.vue', import.meta.url), 'utf8');
  assert.match(component, /<ScoreCounter :value="value" :scope="scope"/);
  assert.match(component, /:enabled="motionEnabled && visible" animate-decrease/);
  assert.equal(arena.match(/:motion-enabled="scoreMotion" :scope="scoreScope"/g)?.length, 2);
  assert.equal(header.match(/:scope="scoreScope" :enabled="scoreMotion"/g)?.length, 2);
});

test('labels fade in over 200ms and out over 100ms without an entrance delay', () => {
  const component = readFileSync(new URL('../ui/components/ScoreDifferenceLabel.vue', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../ui/broadcast.css', import.meta.url), 'utf8');
  assert.match(component, /<Transition name="score-delta-fade">/);
  assert.match(css, /\.score-delta-fade-enter-active \{ transition: left 100ms linear, opacity 200ms ease; \}/);
  assert.match(css, /\.score-delta-fade-leave-active \{ transition: left 100ms linear, opacity 100ms ease; \}/);
  assert.match(css, /\.score-delta-fade-enter-from, \.score-delta-fade-leave-to \{ opacity: 0; \}/);
});
