import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreDifference } from '../ui/scoreDifference.ts';

test('lead fill grows with the actual difference and mirrors sides without moving its centre', () => {
  const small = scoreDifference("1'050'000", "1'000'000");
  const larger = scoreDifference("1'100'000", "1'000'000");
  const reversed = scoreDifference("1'000'000", "1'100'000");
  assert.equal(small.delta, 50000);
  assert.ok(small.scale < 0 && larger.scale < small.scale);
  assert.equal(reversed.scale, -larger.scale);
  assert.equal(reversed.delta, -larger.delta!);
  assert.deepEqual(scoreDifference('0', '0'), { delta: 0, scale: 0 });
  assert.equal(scoreDifference("10'000'000", '1').scale, -1);
  assert.equal(scoreDifference('0', "10'000'000").scale, 1);
});

test('length follows a square-root scale rather than a linear or logarithmic scale', () => {
  for (const [delta, expected] of [[1, 0.001], [100, 0.01], [10_000, 0.1], [250_000, 0.5], [810_000, 0.9]] as const) {
    const actual = scoreDifference('0', String(delta)).scale;
    assert.ok(Math.abs(actual - expected) < 1e-12, `square-root length for ${delta}`);
    assert.ok(actual > delta / 1_000_000, 'small differences are more visible than on a linear scale');
  }
  const steps = [10_000, 40_000, 90_000].map(delta => scoreDifference('0', String(delta)).scale);
  assert.ok(Math.abs((steps[1]! - steps[0]!) - (steps[2]! - steps[1]!)) < 1e-12,
    'equally spaced square roots produce equal length increments');
});

test('length depends only on the absolute difference and grows with diminishing increments', () => {
  assert.equal(scoreDifference("1'021'500", "1'000'000").scale, scoreDifference("21'500", '0').scale);
  const steps = [0, 1, 10, 1_000, 10_000, 21_500, 22_000, 22_500, 250_000, 999_999]
    .map(delta => scoreDifference('0', String(delta)).scale);
  assert.ok(steps.every((value, index) => index === 0 || value > steps[index - 1]!));
  const lengths = [21_500, 22_000, 22_500].map(delta => scoreDifference('0', String(delta)).scale);
  assert.ok(lengths[1]! - lengths[0]! > lengths[2]! - lengths[1]!, 'equal score increments grow more slowly at larger differences');
  assert.ok(scoreDifference('0', '250000').scale < 1, 'the old 250k limit no longer fills the track');
});

test('one million fills either half-track and larger differences clamp only the length', () => {
  for (const delta of [1_000_000, 1_000_001, 2_000_000, Number.MAX_SAFE_INTEGER]) {
    assert.deepEqual(scoreDifference(String(delta), '0'), { delta, scale: -1 });
    assert.deepEqual(scoreDifference('0', String(delta)), { delta: -delta, scale: 1 });
  }
  assert.ok(scoreDifference('0', '999999').scale < 1);
});

test('unknown totals clear the fill and stay distinct from a real zero', () => {
  for (const value of ['—', '', ' ', '-1', 'NaN', 'Infinity']) {
    assert.deepEqual(scoreDifference(value, '100'), { delta: null, scale: 0 });
    assert.deepEqual(scoreDifference('100', value), { delta: null, scale: 0 });
  }
  const zero = scoreDifference('0', '100');
  assert.equal(zero.delta, -100);
  assert.ok(zero.scale > 0 && zero.scale < 1);
});
