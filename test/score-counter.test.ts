import test from 'node:test';
import assert from 'node:assert/strict';
import { ScoreCounter, parseCounterScore } from '../ui/scoreCounter.ts';
import { formatCounterScore } from '../ui/scoreFormat.ts';

test('scores interpolate through successive display frames and land exactly on the received target', () => {
  const c = new ScoreCounter(); c.update(1000,0,false); c.update(2200,100,true);
  const values: number[] = [];
  for (const now of [116,132,148,164,180,196,212,220]) { c.tick(now); values.push(c.value!); }
  assert.deepEqual(values, [1160,1320,1480,1640,1800,1960,2120,2200]);
  assert.equal(c.tick(300),false); assert.equal(c.value,2200);
});
test('new targets continue from the current display without a jump, old-target queue or reversal', () => {
  const c = new ScoreCounter(); c.update(0,0,false); c.update(1200,0,true); c.tick(60);
  assert.equal(c.value,600); c.update(2400,60,true); assert.equal(c.value,600);
  c.tick(120); assert.equal(c.value,1500); c.update(2400,120,true);
  c.tick(180); assert.equal(c.value,2400, 'duplicate snapshots do not restart the interpolation');
});
test('Ranking, reduced motion, new context, corrections, unknown and resets snap immediately', () => {
  for (const final of [0,500,2400,null]) {
    const c=new ScoreCounter();c.update(1000,0,false);c.update(2000,0,true);c.tick(16);
    c.update(final,20,false);c.tick(500);assert.equal(c.value,final);
  }
  const c=new ScoreCounter(); c.update(1000,0,false);c.update(2200,0,true);c.tick(20);
  c.update(1800,30,true); assert.equal(c.value,1800,'any downward target correction is exact, even if above the interpolated value');
  c.update(null,40,true);c.update(3000,50,true);assert.equal(c.value,3000,'rejoining unknown is a silent baseline');
});
test('difference counters interpolate both widening and narrowing leads with the same 120ms timing', () => {
  const c = new ScoreCounter();
  c.update(50_000, 0, false, true);
  c.update(74_000, 0, true, true);
  c.tick(60);
  assert.equal(c.value, 62_000);
  c.update(38_000, 60, true, true);
  assert.equal(c.value, 62_000, 'a narrowing lead starts from the currently rendered number');
  c.tick(120);
  assert.equal(c.value, 50_000);
  c.update(38_000, 120, true, true);
  c.tick(180);
  assert.equal(c.value, 38_000, 'duplicate snapshots do not delay the exact target');
  assert.equal(c.tick(200), false);
});

test('difference counters snap at hidden, new-context and unavailable-score boundaries', () => {
  const c = new ScoreCounter();
  c.update(50_000, 0, false, true);
  c.update(74_000, 0, true, true);
  c.tick(60);
  c.update(74_000, 60, false, true);
  assert.equal(c.value, 74_000, 'the outgoing label stops counting during its fade');
  assert.equal(c.tick(120), false);
  c.update(10_000, 120, false, true);
  assert.equal(c.value, 10_000, 'a returning lead establishes its latest baseline immediately');
  c.update(null, 130, true, true);
  c.update(20_000, 140, true, true);
  assert.equal(c.value, 20_000);
});

test('preserves exact zero, unknown, safe integers and three-digit apostrophe grouping', () => {
  assert.equal(parseCounterScore('0'),0);assert.equal(parseCounterScore("1'050'000"),1050000);
  for(const text of ['—','-1','NaN','1.5','9007199254740992',"105'0000"])assert.equal(parseCounterScore(text),null);
  assert.equal(formatCounterScore(1050123.8),"1'050'123");
  assert.equal(formatCounterScore(9999),"9'999");
});
